import { describe, expect, it } from "vitest";
import { compare, opportunities, siteSnapshot, topPages, topQueries, trafficSources } from "../src/analytics.js";
import { Ga4Api } from "../src/google/ga4.js";
import { GscApi } from "../src/google/gsc.js";
import { fakeGoogleFetch } from "./fake-google.js";

const token = async () => "tok";

describe("GA4 reports", () => {
  it("top pages compute average engagement per user and send a correct request", async () => {
    const { fetchImpl, calls } = fakeGoogleFetch({
      ga: () => ({
        dims: ["pagePath", "pageTitle"],
        mets: ["screenPageViews", "activeUsers", "userEngagementDuration"],
        rows: [{ d: ["/a", "A"], m: [100, 40, 4000] }, { d: ["/b", "B"], m: [10, 0, 0] }],
      }),
    });
    const ga = new Ga4Api(token, fetchImpl);
    const out = await topPages(ga, "123", { days: 7, limit: 5, pathContains: "/posts/" });
    expect(out.rows[0]).toEqual({ pagePath: "/a", pageTitle: "A", screenPageViews: 100, activeUsers: 40, avgEngagementSeconds: 100 });
    expect(out.rows[1]!.avgEngagementSeconds).toBe(0);
    expect(calls[0]!.url).toBe("https://analyticsdata.googleapis.com/v1beta/properties/123:runReport");
    expect(calls[0]!.auth).toBe("Bearer tok");
    expect(calls[0]!.body!.limit).toBe(5);
    expect(JSON.stringify(calls[0]!.body!.dimensionFilter)).toContain("/posts/");
  });

  it("traffic sources map groupings to GA4 dimensions", async () => {
    const { fetchImpl, calls } = fakeGoogleFetch({ ga: () => ({ dims: ["sessionSourceMedium"], mets: ["sessions"], rows: [] }) });
    const out = await trafficSources(new Ga4Api(token, fetchImpl), "1", { groupBy: "source_medium" });
    expect(out.groupBy).toBe("sessionSourceMedium");
    expect(calls[0]!.body!.dimensions).toEqual([{ name: "sessionSourceMedium" }]);
  });
});

describe("Search Console reports", () => {
  const rows = [
    { keys: ["mcp server", "/a"], clicks: 5, impressions: 900, ctr: 0.0055, position: 8.2 },
    { keys: ["ruby gem", "/b"], clicks: 50, impressions: 400, ctr: 0.125, position: 2.1 },
    { keys: ["vercel oauth", "/c"], clicks: 1, impressions: 300, ctr: 0.0033, position: 14.6 },
    { keys: ["tiny", "/d"], clicks: 0, impressions: 5, ctr: 0, position: 9 },
    { keys: ["far away", "/e"], clicks: 0, impressions: 500, ctr: 0, position: 45 },
  ];

  it("opportunities keep mid-ranking queries with enough impressions", async () => {
    const { fetchImpl, calls } = fakeGoogleFetch({ gsc: () => rows });
    const out = await opportunities(new GscApi(token, fetchImpl), "sc-domain:example.com", {});
    type R = { query?: string; page?: string };
    expect(out.rows.map((r) => (r as R).query)).toEqual(["mcp server", "vercel oauth"]);
    expect((out.rows[0] as R).page).toBe("/a");
    expect(calls[0]!.url).toBe("https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query");
  });

  it("top queries sort by the requested metric", async () => {
    const { fetchImpl } = fakeGoogleFetch({ gsc: () => rows.map((r) => ({ ...r, keys: [r.keys[0]!] })) });
    const gsc = new GscApi(token, fetchImpl);
    expect((await topQueries(gsc, "s", { limit: 2 })).rows.map((r) => r.query)).toEqual(["ruby gem", "mcp server"]);
    expect((await topQueries(gsc, "s", { limit: 2, orderBy: "impressions" })).rows.map((r) => r.query)).toEqual(["mcp server", "far away"]);
  });
});

describe("compare", () => {
  it("returns only growing items, biggest growth first, new items included", () => {
    const cur = [{ k: "a", v: 10 }, { k: "b", v: 5 }, { k: "c", v: 1 }];
    const prev = [{ k: "a", v: 9 }, { k: "b", v: 8 }];
    const out = compare(cur, prev, (r) => r.k, (r) => r.v, 10);
    expect(out.map((c) => [c.item.k, c.change])).toEqual([["a", 1], ["c", 1]]);
  });
});

describe("siteSnapshot", () => {
  it("combines all sections and reports a failing API per section", async () => {
    const { fetchImpl } = fakeGoogleFetch({
      ga: (body) => {
        const dims = (body.dimensions as { name: string }[]).map((d) => d.name);
        const mets = (body.metrics as { name: string }[]).map((m) => m.name);
        const start = (body.dateRanges as { startDate: string }[])[0]!.startDate;
        const views = start === "2026-01-01" ? 50 : 20;
        return { dims, mets, rows: [{ d: dims.map((d) => `${d}-x`), m: mets.map(() => views) }] };
      },
      gsc: () => ({ status: 403, message: "User does not have sufficient permission" }),
    });
    const out = await siteSnapshot(
      { ga: { api: new Ga4Api(token, fetchImpl), propertyId: "1" }, gsc: { api: new GscApi(token, fetchImpl), siteUrl: "s" } },
      { startDate: "2026-01-01", endDate: "2026-01-07", limit: 5 },
    );
    expect(Array.isArray(out.topPages)).toBe(true);
    expect(out.risingPages).toEqual([{ pagePath: "pagePath-x", pageTitle: "pageTitle-x", views: 50, previousViews: 20, change: 30 }]);
    expect(out.analyticsPeriod).toEqual({ current: { startDate: "2026-01-01", endDate: "2026-01-07" }, previous: { startDate: "2025-12-25", endDate: "2025-12-31" } });
    expect(out.topQueries).toEqual({ error: "User does not have sufficient permission" });
  });

  it("says which part is not configured", async () => {
    const out = await siteSnapshot({}, {});
    expect(out.analytics).toMatch(/GA4_PROPERTY_ID/);
    expect(out.search).toMatch(/GSC_SITE_URL/);
  });
});
