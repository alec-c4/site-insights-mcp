/** A fake of the two Google APIs, enough to drive the tools end to end. */

export interface Call {
  url: string;
  body: Record<string, unknown> | undefined;
  auth: string | null;
}

type GaRow = { d: string[]; m: (number | string)[] };

export function fakeGoogleFetch(opts: {
  ga?: (body: Record<string, unknown>) => { dims: string[]; mets: string[]; rows: GaRow[] } | { status: number; message: string };
  gsc?: (body: Record<string, unknown>) => { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }[] | { status: number; message: string };
}) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    const headers = new Headers(init?.headers);
    calls.push({ url, body, auth: headers.get("authorization") });

    if (url.includes("analyticsdata.googleapis.com") && url.endsWith(":runReport") && opts.ga) {
      const out = opts.ga(body!);
      if ("status" in out) return Response.json({ error: { message: out.message } }, { status: out.status });
      return Response.json({
        dimensionHeaders: out.dims.map((name) => ({ name })),
        metricHeaders: out.mets.map((name) => ({ name })),
        rows: out.rows.map((r) => ({ dimensionValues: r.d.map((value) => ({ value })), metricValues: r.m.map((v) => ({ value: String(v) })) })),
        rowCount: out.rows.length,
      });
    }
    if (url.includes("analyticsdata.googleapis.com") && url.endsWith("/metadata")) {
      return Response.json({
        dimensions: [{ apiName: "pagePath", uiName: "Page path" }, { apiName: "country", uiName: "Country" }],
        metrics: [{ apiName: "activeUsers", uiName: "Active users", type: "TYPE_INTEGER" }],
      });
    }
    if (url.endsWith("/webmasters/v3/sites")) {
      return Response.json({ siteEntry: [{ siteUrl: "sc-domain:example.com", permissionLevel: "siteRestrictedUser" }] });
    }
    if (url.includes("/searchAnalytics/query") && opts.gsc) {
      const out = opts.gsc(body!);
      if ("status" in out) return Response.json({ error: { message: out.message } }, { status: out.status });
      return Response.json({ rows: out });
    }
    return Response.json({ error: { message: "not found" } }, { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}
