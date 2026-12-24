import { previousRange, resolveRange, type DateRange, type RangeInput } from "./dates.js";
import type { Ga4Api, Row } from "./google/ga4.js";
import type { GscApi, GscRow } from "./google/gsc.js";

/**
 * Higher-level reports built on the raw APIs. These are what the MCP tools
 * return: compact, already-computed answers for content planning, so an agent
 * does not have to know GA4 dimension names to get a useful picture of a site.
 */

export const GA_LAG_DAYS = 1;
export const GSC_LAG_DAYS = 3;

export interface Services {
  ga?: { api: Ga4Api; propertyId: string };
  gsc?: { api: GscApi; siteUrl: string };
}

const SOURCE_DIMENSIONS = {
  channel: "sessionDefaultChannelGroup",
  source_medium: "sessionSourceMedium",
  source: "sessionSource",
  referrer: "pageReferrer",
  campaign: "sessionCampaignName",
} as const;
export type SourceGrouping = keyof typeof SOURCE_DIMENSIONS;

function gaRange(input: RangeInput): DateRange {
  return resolveRange(input, { lagDays: GA_LAG_DAYS });
}

function gscRange(input: RangeInput): DateRange {
  return resolveRange(input, { lagDays: GSC_LAG_DAYS });
}

export async function topPages(ga: Ga4Api, propertyId: string, input: RangeInput & { limit?: number; pathContains?: string }) {
  const range = gaRange(input);
  const report = await ga.runReport(propertyId, {
    dateRanges: [range],
    dimensions: [{ name: "pagePath" }, { name: "pageTitle" }],
    metrics: [{ name: "screenPageViews" }, { name: "activeUsers" }, { name: "userEngagementDuration" }],
    orderBys: [{ metric: { metricName: "screenPageViews" }, desc: true }],
    limit: input.limit ?? 20,
    ...(input.pathContains
      ? { dimensionFilter: { filter: { fieldName: "pagePath", stringFilter: { matchType: "CONTAINS", value: input.pathContains } } } }
      : {}),
  });
  const rows = report.rows.map((r) => {
    const users = Number(r.activeUsers) || 0;
    const { userEngagementDuration, ...rest } = r;
    return { ...rest, avgEngagementSeconds: users ? Math.round(Number(userEngagementDuration) / users) : 0 };
  });
  return { range, rows };
}

export async function trafficSources(ga: Ga4Api, propertyId: string, input: RangeInput & { groupBy?: SourceGrouping; limit?: number }) {
  const range = gaRange(input);
  const dimension = SOURCE_DIMENSIONS[input.groupBy ?? "channel"];
  const report = await ga.runReport(propertyId, {
    dateRanges: [range],
    dimensions: [{ name: dimension }],
    metrics: [{ name: "sessions" }, { name: "activeUsers" }, { name: "engagedSessions" }, { name: "engagementRate" }],
    orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
    limit: input.limit ?? 20,
  });
  return { range, groupBy: dimension, rows: report.rows };
}

export async function countries(ga: Ga4Api, propertyId: string, input: RangeInput & { limit?: number; includeLanguage?: boolean }) {
  const range = gaRange(input);
  const report = await ga.runReport(propertyId, {
    dateRanges: [range],
    dimensions: [{ name: "country" }, ...(input.includeLanguage ? [{ name: "language" }] : [])],
    metrics: [{ name: "activeUsers" }, { name: "sessions" }, { name: "screenPageViews" }],
    orderBys: [{ metric: { metricName: "activeUsers" }, desc: true }],
    limit: input.limit ?? 20,
  });
  return { range, rows: report.rows };
}

export async function topQueries(gsc: GscApi, siteUrl: string, input: RangeInput & { limit?: number; byPage?: boolean; orderBy?: "clicks" | "impressions" }) {
  const range = gscRange(input);
  const dimensions = input.byPage ? (["query", "page"] as const) : (["query"] as const);
  const rows = await gsc.query(siteUrl, { ...range, dimensions: [...dimensions], rowLimit: Math.min(Math.max((input.limit ?? 25) * 4, 100), 25000) });
  const key = input.orderBy ?? "clicks";
  rows.sort((a, b) => b[key] - a[key] || b.impressions - a.impressions);
  return { range, rows: rows.slice(0, input.limit ?? 25) };
}

/**
 * Queries that already earn impressions but rank just below the top results
 * or get few clicks for their position. These are the cheapest wins: refresh
 * the ranking page, or write a dedicated piece of content for the query.
 */
export async function opportunities(
  gsc: GscApi,
  siteUrl: string,
  input: RangeInput & { minImpressions?: number; minPosition?: number; maxPosition?: number; limit?: number },
) {
  const range = gscRange(input);
  const minImpressions = input.minImpressions ?? 30;
  const minPosition = input.minPosition ?? 4;
  const maxPosition = input.maxPosition ?? 20;
  const rows = await gsc.query(siteUrl, { ...range, dimensions: ["query", "page"], rowLimit: 5000 });
  const candidates = rows
    .filter((r) => r.impressions >= minImpressions && r.position >= minPosition && r.position <= maxPosition)
    .map((r) => ({
      ...r,
      reason: r.position <= 10 ? "on page one but below the top results: improve the page" : "just off page one: a focused page could rank",
      // Simple potential score: impressions weighted by how close the query is to the top.
      score: Math.round(r.impressions * (1 / Math.max(r.position - 2, 1)) * (1 - r.ctr) * 10) / 10,
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, input.limit ?? 25);
  return { range, criteria: { minImpressions, minPosition, maxPosition }, rows: candidates };
}

interface Change<T> {
  item: T;
  current: number;
  previous: number;
  change: number;
}

/** Compares two lists by key and returns items sorted by absolute growth. */
export function compare<T extends Record<string, unknown>>(current: T[], previous: T[], key: (row: T) => string, metric: (row: T) => number, limit: number): Change<T>[] {
  const prev = new Map(previous.map((r) => [key(r), metric(r)]));
  return current
    .map((item) => {
      const before = prev.get(key(item)) ?? 0;
      const now = metric(item);
      return { item, current: now, previous: before, change: now - before };
    })
    .filter((c) => c.change > 0)
    .sort((a, b) => b.change - a.change)
    .slice(0, limit);
}

type Section<T> = { ok: true; data: T } | { ok: false; error: string };

async function section<T>(run: () => Promise<T>): Promise<Section<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * One call that gives a full picture of what the audience reads and searches
 * for, and what is growing compared with the previous period of equal length.
 */
export async function siteSnapshot(services: Services, input: RangeInput & { limit?: number }) {
  const limit = input.limit ?? 10;
  const result: Record<string, unknown> = {};

  const tasks: Promise<void>[] = [];
  if (services.ga) {
    const { api, propertyId } = services.ga;
    const range = gaRange(input);
    const prev = previousRange(range);
    result.analyticsPeriod = { current: range, previous: prev };
    tasks.push(
      section(() => topPages(api, propertyId, { ...range, limit })).then((s) => void (result.topPages = s.ok ? s.data.rows : { error: s.error })),
      section(() => trafficSources(api, propertyId, { ...range, groupBy: "channel", limit })).then((s) => void (result.channels = s.ok ? s.data.rows : { error: s.error })),
      section(() => trafficSources(api, propertyId, { ...range, groupBy: "source", limit })).then((s) => void (result.sources = s.ok ? s.data.rows : { error: s.error })),
      section(() => countries(api, propertyId, { ...range, limit })).then((s) => void (result.countries = s.ok ? s.data.rows : { error: s.error })),
      section(async () => {
        const [cur, before] = await Promise.all([topPages(api, propertyId, { ...range, limit: 100 }), topPages(api, propertyId, { ...prev, limit: 200 })]);
        return compare<Row>(cur.rows, before.rows, (r) => String(r.pagePath), (r) => Number(r.screenPageViews) || 0, limit).map((c) => ({
          pagePath: c.item.pagePath,
          pageTitle: c.item.pageTitle,
          views: c.current,
          previousViews: c.previous,
          change: c.change,
        }));
      }).then((s) => void (result.risingPages = s.ok ? s.data : { error: s.error })),
    );
  } else {
    result.analytics = "not configured (set GA4_PROPERTY_ID)";
  }

  if (services.gsc) {
    const { api, siteUrl } = services.gsc;
    const range = gscRange(input);
    const prev = previousRange(range);
    result.searchPeriod = { current: range, previous: prev };
    tasks.push(
      section(() => topQueries(api, siteUrl, { ...range, limit })).then((s) => void (result.topQueries = s.ok ? s.data.rows : { error: s.error })),
      section(async () => {
        const [cur, before] = await Promise.all([
          api.query(siteUrl, { ...range, dimensions: ["query"], rowLimit: 1000 }),
          api.query(siteUrl, { ...prev, dimensions: ["query"], rowLimit: 2000 }),
        ]);
        return compare<GscRow>(cur, before, (r) => String(r.query), (r) => r.impressions, limit).map((c) => ({
          query: c.item.query,
          impressions: c.current,
          previousImpressions: c.previous,
          change: c.change,
          clicks: c.item.clicks,
          position: c.item.position,
          isNew: c.previous === 0,
        }));
      }).then((s) => void (result.risingQueries = s.ok ? s.data : { error: s.error })),
      section(() => opportunities(api, siteUrl, { ...range, limit })).then((s) => void (result.opportunities = s.ok ? s.data.rows : { error: s.error })),
    );
  } else {
    result.search = "not configured (set GSC_SITE_URL)";
  }

  await Promise.all(tasks);
  return result;
}
