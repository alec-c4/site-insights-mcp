import { describe, expect, it } from "vitest";
import { authorize, exchange, makeApp, req } from "./helpers.js";
import { fakeGoogleFetch } from "./fake-google.js";

async function call(app: ReturnType<typeof makeApp>, token: string, name: string, args: Record<string, unknown>) {
  const res = await req(app, "/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  const raw = await res.text();
  const json = raw.trim().startsWith("{") ? raw : (raw.split("\n").find((l) => l.startsWith("data:")) ?? "").slice(5);
  return JSON.parse(json) as { result: { content: { text: string }[]; isError?: boolean } };
}

async function tokenFor(app: ReturnType<typeof makeApp>) {
  const flow = await authorize(app);
  return ((await (await exchange(app, flow)).json()) as { access_token: string }).access_token;
}

describe("MCP tools over HTTP", () => {
  it("ga_top_pages returns rows from GA4", async () => {
    const { fetchImpl } = fakeGoogleFetch({
      ga: () => ({ dims: ["pagePath", "pageTitle"], mets: ["screenPageViews", "activeUsers", "userEngagementDuration"], rows: [{ d: ["/x", "X"], m: [7, 7, 70] }] }),
    });
    const app = makeApp({ fetch: fetchImpl });
    const out = await call(app, await tokenFor(app), "ga_top_pages", { days: 7 });
    expect(out.result.isError).toBeFalsy();
    expect(JSON.parse(out.result.content[0]!.text).rows[0].pagePath).toBe("/x");
  });

  it("turns Google permission errors into a helpful tool error", async () => {
    const { fetchImpl } = fakeGoogleFetch({ gsc: () => ({ status: 403, message: "User does not have sufficient permission for site" }) });
    const app = makeApp({ fetch: fetchImpl });
    const out = await call(app, await tokenFor(app), "gsc_top_queries", {});
    expect(out.result.isError).toBe(true);
    expect(out.result.content[0]!.text).toMatch(/service account is added as a user/);
  });

  it("ga_run_report builds filters and ordering", async () => {
    const seen: Record<string, unknown>[] = [];
    const { fetchImpl } = fakeGoogleFetch({
      ga: (body) => {
        seen.push(body);
        return { dims: ["country"], mets: ["sessions"], rows: [{ d: ["Germany"], m: [3] }] };
      },
    });
    const app = makeApp({ fetch: fetchImpl });
    const out = await call(app, await tokenFor(app), "ga_run_report", {
      dimensions: ["country"],
      metrics: ["sessions"],
      filters: [{ field: "pagePath", value: "/docs" }, { field: "country", matchType: "EXACT", value: "Russia", exclude: true }],
    });
    expect(out.result.isError).toBeFalsy();
    expect(seen[0]!.orderBys).toEqual([{ metric: { metricName: "sessions" }, desc: true }]);
    expect(JSON.stringify(seen[0]!.dimensionFilter)).toContain("notExpression");
  });

  it("validates input", async () => {
    const app = makeApp();
    const out = await call(app, await tokenFor(app), "ga_run_report", { metrics: [] });
    expect(out.result.isError).toBe(true);
  });
});
