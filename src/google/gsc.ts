import { googleFetch, type AccessTokenProvider } from "./client.js";

const BASE = "https://www.googleapis.com/webmasters/v3";

export type GscDimension = "query" | "page" | "country" | "device" | "date" | "searchAppearance";

export interface GscQueryRequest {
  startDate: string;
  endDate: string;
  dimensions?: GscDimension[];
  type?: "web" | "image" | "video" | "news" | "discover" | "googleNews";
  dimensionFilterGroups?: { groupType?: "and"; filters: { dimension: GscDimension; operator: string; expression: string }[] }[];
  aggregationType?: "auto" | "byPage" | "byProperty";
  rowLimit?: number;
  startRow?: number;
  dataState?: "final" | "all";
}

export interface GscRow {
  [dimension: string]: string | number;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

interface RawRows {
  rows?: { keys?: string[]; clicks?: number; impressions?: number; ctr?: number; position?: number }[];
  responseAggregationType?: string;
}

export function parseRows(raw: RawRows, dimensions: GscDimension[] = []): GscRow[] {
  return (raw.rows ?? []).map((r) => {
    const row: GscRow = {
      clicks: r.clicks ?? 0,
      impressions: r.impressions ?? 0,
      ctr: Math.round((r.ctr ?? 0) * 10000) / 10000,
      position: Math.round((r.position ?? 0) * 10) / 10,
    };
    dimensions.forEach((d, i) => (row[d] = r.keys?.[i] ?? ""));
    return row;
  });
}

export class GscApi {
  constructor(
    private readonly getToken: AccessTokenProvider,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async listSites(): Promise<{ siteUrl: string; permissionLevel: string }[]> {
    const raw = await googleFetch<{ siteEntry?: { siteUrl: string; permissionLevel: string }[] }>("gsc", this.getToken, this.fetchImpl, `${BASE}/sites`);
    return raw.siteEntry ?? [];
  }

  async query(siteUrl: string, request: GscQueryRequest): Promise<GscRow[]> {
    const raw = await googleFetch<RawRows>(
      "gsc",
      this.getToken,
      this.fetchImpl,
      `${BASE}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
      request,
    );
    return parseRows(raw, request.dimensions);
  }
}
