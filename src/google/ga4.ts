import { googleFetch, type AccessTokenProvider } from "./client.js";

const BASE = "https://analyticsdata.googleapis.com/v1beta";

export type Row = Record<string, string | number>;

export interface Ga4ReportRequest {
  dateRanges: { startDate: string; endDate: string; name?: string }[];
  dimensions?: { name: string }[];
  metrics: { name: string }[];
  dimensionFilter?: unknown;
  metricFilter?: unknown;
  orderBys?: unknown[];
  limit?: number;
  offset?: number;
  keepEmptyRows?: boolean;
}

interface RawReport {
  dimensionHeaders?: { name: string }[];
  metricHeaders?: { name: string; type?: string }[];
  rows?: { dimensionValues?: { value?: string }[]; metricValues?: { value?: string }[] }[];
  rowCount?: number;
  metadata?: { currencyCode?: string; timeZone?: string; dataLossFromOtherRow?: boolean };
}

export interface Ga4Report {
  rows: Row[];
  rowCount: number;
  timeZone?: string;
  dataLossFromOtherRow?: boolean;
}

export function parseReport(raw: RawReport): Ga4Report {
  const dims = raw.dimensionHeaders?.map((h) => h.name) ?? [];
  const mets = raw.metricHeaders?.map((h) => h.name) ?? [];
  const rows = (raw.rows ?? []).map((r) => {
    const row: Row = {};
    dims.forEach((d, i) => (row[d] = r.dimensionValues?.[i]?.value ?? ""));
    mets.forEach((m, i) => {
      const v = r.metricValues?.[i]?.value ?? "0";
      const n = Number(v);
      row[m] = Number.isFinite(n) ? Math.round(n * 1000) / 1000 : v;
    });
    return row;
  });
  return {
    rows,
    rowCount: raw.rowCount ?? rows.length,
    timeZone: raw.metadata?.timeZone,
    dataLossFromOtherRow: raw.metadata?.dataLossFromOtherRow,
  };
}

export interface Ga4Metadata {
  dimensions: { apiName: string; uiName?: string; category?: string }[];
  metrics: { apiName: string; uiName?: string; category?: string; type?: string }[];
}

export class Ga4Api {
  constructor(
    private readonly getToken: AccessTokenProvider,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async runReport(propertyId: string, request: Ga4ReportRequest): Promise<Ga4Report> {
    const raw = await googleFetch<RawReport>("ga4", this.getToken, this.fetchImpl, `${BASE}/properties/${encodeURIComponent(propertyId)}:runReport`, request);
    return parseReport(raw);
  }

  async getMetadata(propertyId: string): Promise<Ga4Metadata> {
    const raw = await googleFetch<{ dimensions?: Ga4Metadata["dimensions"]; metrics?: Ga4Metadata["metrics"] }>(
      "ga4",
      this.getToken,
      this.fetchImpl,
      `${BASE}/properties/${encodeURIComponent(propertyId)}/metadata`,
    );
    return {
      dimensions: (raw.dimensions ?? []).map(({ apiName, uiName, category }) => ({ apiName, uiName, category })),
      metrics: (raw.metrics ?? []).map(({ apiName, uiName, category, type }) => ({ apiName, uiName, category, type })),
    };
  }
}
