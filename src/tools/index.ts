import type { AuthInfo, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { countries, opportunities, siteSnapshot, topPages, topQueries, trafficSources, type Services } from "../analytics.js";
import { resolveRange } from "../dates.js";
import { GoogleApiError } from "../google/client.js";
import type { Ga4Api } from "../google/ga4.js";
import type { GscApi } from "../google/gsc.js";

export interface ToolDeps {
  /** API clients authorized for the caller of the current request. */
  apisFor: (authInfo?: AuthInfo) => { ga: Ga4Api; gsc: GscApi };
  defaultPropertyId?: string;
  defaultSiteUrl?: string;
}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const range = {
  days: z.number().int().min(1).max(540).optional().describe("Length of the period in days, ending at the latest complete day. Default 28."),
  startDate: date.optional().describe("Start date, YYYY-MM-DD. Overrides days."),
  endDate: date.optional().describe("End date, YYYY-MM-DD. Defaults to the latest complete day."),
};
const propertyId = z.string().regex(/^\d+$/).optional().describe("GA4 property ID (numeric). Defaults to the server's GA4_PROPERTY_ID.");
const siteUrl = z.string().min(1).optional().describe('Search Console property, e.g. "sc-domain:example.com" or "https://example.com/". Defaults to GSC_SITE_URL.');
const limit = (def: number, max: number) => z.number().int().min(1).max(max).optional().describe(`Maximum rows to return. Default ${def}.`);

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 1) }] };
}

function fail(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  const hint = err instanceof GoogleApiError ? err.hint() : undefined;
  return { isError: true, content: [{ type: "text", text: hint ? `${message}\nHint: ${hint}` : message }] };
}

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (err) {
    return fail(err);
  }
}

type Ctx = { http?: { authInfo?: AuthInfo } };

export function registerTools(server: McpServer, deps: ToolDeps): void {
  const apis = (ctx: Ctx) => deps.apisFor(ctx.http?.authInfo);
  const pid = (id?: string) => {
    const value = id ?? deps.defaultPropertyId;
    if (!value) throw new Error("No GA4 property: pass propertyId or set GA4_PROPERTY_ID on the server.");
    return value;
  };
  const site = (url?: string) => {
    const value = url ?? deps.defaultSiteUrl;
    if (!value) throw new Error("No Search Console property: pass siteUrl or set GSC_SITE_URL on the server.");
    return value;
  };

  server.registerTool(
    "site_snapshot",
    {
      title: "Site snapshot",
      description:
        "One-call overview for content planning: top pages, traffic channels and sources, countries, top search queries, " +
        "queries and pages that grew compared with the previous period of equal length, and search ranking opportunities. " +
        "Sections that are not configured or fail are reported individually.",
      inputSchema: z.object({ ...range, limit: limit(10, 50), propertyId, siteUrl }),
      annotations: READ_ONLY,
    },
    async (args, ctx) =>
      run(() => {
        const services: Services = {};
        const p = args.propertyId ?? deps.defaultPropertyId;
        const s = args.siteUrl ?? deps.defaultSiteUrl;
        if (p) services.ga = { api: apis(ctx).ga, propertyId: p };
        if (s) services.gsc = { api: apis(ctx).gsc, siteUrl: s };
        return siteSnapshot(services, args);
      }),
  );

  server.registerTool(
    "ga_top_pages",
    {
      title: "GA4: top pages",
      description: "Most viewed pages with views, active users and average engagement time per user (seconds).",
      inputSchema: z.object({ ...range, limit: limit(20, 500), pathContains: z.string().optional().describe("Only pages whose path contains this text."), propertyId }),
      annotations: READ_ONLY,
    },
    async (args, ctx) => run(() => topPages(apis(ctx).ga, pid(args.propertyId), args)),
  );

  server.registerTool(
    "ga_traffic_sources",
    {
      title: "GA4: traffic sources",
      description: "Where visitors come from, grouped by default channel, source / medium, source, referrer or campaign.",
      inputSchema: z.object({
        ...range,
        groupBy: z.enum(["channel", "source_medium", "source", "referrer", "campaign"]).optional().describe("Grouping. Default channel."),
        limit: limit(20, 500),
        propertyId,
      }),
      annotations: READ_ONLY,
    },
    async (args, ctx) => run(() => trafficSources(apis(ctx).ga, pid(args.propertyId), args)),
  );

  server.registerTool(
    "ga_countries",
    {
      title: "GA4: countries",
      description: "Visitors by country, optionally split by browser language.",
      inputSchema: z.object({ ...range, limit: limit(20, 500), includeLanguage: z.boolean().optional(), propertyId }),
      annotations: READ_ONLY,
    },
    async (args, ctx) => run(() => countries(apis(ctx).ga, pid(args.propertyId), args)),
  );

  const stringFilter = z.object({
    field: z.string().describe("Dimension API name, e.g. pagePath."),
    matchType: z.enum(["EXACT", "BEGINS_WITH", "ENDS_WITH", "CONTAINS", "FULL_REGEXP", "PARTIAL_REGEXP"]).default("CONTAINS"),
    value: z.string(),
    caseSensitive: z.boolean().optional(),
    exclude: z.boolean().optional().describe("Exclude matching rows instead of keeping them."),
  });

  server.registerTool(
    "ga_run_report",
    {
      title: "GA4: custom report",
      description:
        "Runs any GA4 Data API report. Use ga_metadata to look up dimension and metric API names " +
        "(e.g. dimensions pagePath, country, sessionSource, date; metrics screenPageViews, activeUsers, sessions).",
      inputSchema: z.object({
        ...range,
        dimensions: z.array(z.string()).max(9).default([]),
        metrics: z.array(z.string()).min(1).max(10),
        filters: z.array(stringFilter).max(10).optional().describe("Dimension filters, combined with AND."),
        orderBy: z
          .object({ field: z.string(), desc: z.boolean().default(true) })
          .optional()
          .describe("Sort by a metric or dimension name. Defaults to the first metric, descending."),
        limit: limit(100, 10000),
        propertyId,
      }),
      annotations: READ_ONLY,
    },
    async (args, ctx) =>
      run(async () => {
        const dateRange = resolveRange(args, { lagDays: 1 });
        const expressions = (args.filters ?? []).map((f) => {
          const filter = { filter: { fieldName: f.field, stringFilter: { matchType: f.matchType, value: f.value, caseSensitive: f.caseSensitive ?? false } } };
          return f.exclude ? { notExpression: filter } : filter;
        });
        const sortField = args.orderBy?.field ?? args.metrics[0]!;
        const isMetric = args.metrics.includes(sortField);
        const report = await apis(ctx).ga.runReport(pid(args.propertyId), {
          dateRanges: [dateRange],
          dimensions: args.dimensions.map((name) => ({ name })),
          metrics: args.metrics.map((name) => ({ name })),
          ...(expressions.length === 1 ? { dimensionFilter: expressions[0] } : {}),
          ...(expressions.length > 1 ? { dimensionFilter: { andGroup: { expressions } } } : {}),
          orderBys: [isMetric ? { metric: { metricName: sortField }, desc: args.orderBy?.desc ?? true } : { dimension: { dimensionName: sortField }, desc: args.orderBy?.desc ?? false }],
          limit: args.limit ?? 100,
        });
        return { range: dateRange, ...report };
      }),
  );

  server.registerTool(
    "ga_metadata",
    {
      title: "GA4: dimensions and metrics",
      description: "Lists the dimension and metric API names available for the GA4 property, including custom definitions.",
      inputSchema: z.object({ search: z.string().optional().describe("Only names or labels containing this text (case-insensitive)."), propertyId }),
      annotations: READ_ONLY,
    },
    async (args, ctx) =>
      run(async () => {
        const meta = await apis(ctx).ga.getMetadata(pid(args.propertyId));
        const q = args.search?.toLowerCase();
        const match = (m: { apiName: string; uiName?: string }) => !q || m.apiName.toLowerCase().includes(q) || (m.uiName ?? "").toLowerCase().includes(q);
        return { dimensions: meta.dimensions.filter(match), metrics: meta.metrics.filter(match) };
      }),
  );

  server.registerTool(
    "gsc_list_sites",
    {
      title: "Search Console: sites",
      description: "Lists the Search Console properties the connected Google account can read.",
      inputSchema: z.object({}),
      annotations: READ_ONLY,
    },
    async (_args, ctx) => run(() => apis(ctx).gsc.listSites()),
  );

  server.registerTool(
    "gsc_top_queries",
    {
      title: "Search Console: top queries",
      description: "Google search queries that bring visitors, with clicks, impressions, CTR and average position. Data lags about 3 days.",
      inputSchema: z.object({
        ...range,
        limit: limit(25, 1000),
        byPage: z.boolean().optional().describe("Split each query by landing page."),
        orderBy: z.enum(["clicks", "impressions"]).optional(),
        siteUrl,
      }),
      annotations: READ_ONLY,
    },
    async (args, ctx) => run(() => topQueries(apis(ctx).gsc, site(args.siteUrl), args)),
  );

  server.registerTool(
    "gsc_opportunities",
    {
      title: "Search Console: opportunities",
      description:
        "Queries that already get impressions but rank around positions 4 to 20 or have a low CTR, with the page that ranks. " +
        "Useful for deciding which content to improve or write next.",
      inputSchema: z.object({
        ...range,
        minImpressions: z.number().int().min(1).optional().describe("Default 30."),
        minPosition: z.number().min(1).optional().describe("Default 4."),
        maxPosition: z.number().min(1).optional().describe("Default 20."),
        limit: limit(25, 500),
        siteUrl,
      }),
      annotations: READ_ONLY,
    },
    async (args, ctx) => run(() => opportunities(apis(ctx).gsc, site(args.siteUrl), args)),
  );

  const dimension = z.enum(["query", "page", "country", "device", "date", "searchAppearance"]);
  server.registerTool(
    "gsc_search_analytics",
    {
      title: "Search Console: custom query",
      description: "Runs any Search Console search analytics query. Countries are ISO 3166-1 alpha-3 codes, e.g. usa, deu.",
      inputSchema: z.object({
        ...range,
        dimensions: z.array(dimension).max(6).default(["query"]),
        filters: z
          .array(
            z.object({
              dimension,
              operator: z.enum(["equals", "notEquals", "contains", "notContains", "includingRegex", "excludingRegex"]).default("contains"),
              expression: z.string(),
            }),
          )
          .max(10)
          .optional(),
        type: z.enum(["web", "image", "video", "news", "discover", "googleNews"]).optional(),
        aggregationType: z.enum(["auto", "byPage", "byProperty"]).optional(),
        rowLimit: z.number().int().min(1).max(25000).optional().describe("Default 100."),
        startRow: z.number().int().min(0).optional(),
        siteUrl,
      }),
      annotations: READ_ONLY,
    },
    async (args, ctx) =>
      run(async () => {
        const dateRange = resolveRange(args, { lagDays: 3 });
        const rows = await apis(ctx).gsc.query(site(args.siteUrl), {
          ...dateRange,
          dimensions: args.dimensions,
          ...(args.filters?.length ? { dimensionFilterGroups: [{ groupType: "and", filters: args.filters }] } : {}),
          ...(args.type ? { type: args.type } : {}),
          ...(args.aggregationType ? { aggregationType: args.aggregationType } : {}),
          rowLimit: args.rowLimit ?? 100,
          ...(args.startRow ? { startRow: args.startRow } : {}),
        });
        return { range: dateRange, rows };
      }),
  );
}
