import { describe, expect, it } from "vitest";
import { BASE, CLAUDE_CALLBACK, authorize, exchange, form, makeApp, pkce, req, testConfig } from "./helpers.js";

describe("discovery", () => {
  it("serves protected resource metadata that matches the MCP URL", async () => {
    const app = makeApp();
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const res = await req(app, path);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.resource).toBe(`${BASE}/mcp`);
      expect(body.authorization_servers).toEqual([BASE]);
    }
  });

  it("serves authorization server metadata with PKCE, DCR and CIMD", async () => {
    const res = await req(makeApp(), "/.well-known/oauth-authorization-server");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.issuer).toBe(BASE);
    expect(body.code_challenge_methods_supported).toEqual(["S256"]);
    expect(body.token_endpoint_auth_methods_supported).toEqual(["none"]);
    expect(body.client_id_metadata_document_supported).toBe(true);
    expect(body.registration_endpoint).toBe(`${BASE}/register`);
  });

  it("answers unauthenticated MCP requests with 401 and a resource_metadata pointer", async () => {
    const res = await req(makeApp(), "/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("rejects a forged or foreign bearer token", async () => {
    const res = await req(makeApp(), "/mcp", { method: "POST", headers: { authorization: "Bearer abc.def.ghi", "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });
});

describe("public pages", () => {
  it("serves a home page for browsers and JSON for clients", async () => {
    const app = makeApp();
    const html = await req(app, "/", { headers: { accept: "text/html" } });
    expect(html.headers.get("content-type")).toContain("text/html");
    expect(await html.text()).toContain(`${BASE}/mcp`);
    const json = (await (await req(app, "/")).json()) as { mcp: string };
    expect(json.mcp).toBe(`${BASE}/mcp`);
  });

  it("serves a privacy policy that names the scopes and Limited Use", async () => {
    const text = await (await req(makeApp(), "/privacy")).text();
    for (const s of ["analytics.readonly", "webmasters.readonly", "Limited Use", "not stored"]) expect(text).toContain(s);
  });
});

describe("dynamic client registration", () => {
  it("accepts the Claude callback and loopback redirects", async () => {
    const app = makeApp();
    const res = await req(app, "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK, "http://localhost:5555/callback"] }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { client_id: string; token_endpoint_auth_method: string };
    expect(body.client_id).toMatch(/^dcr\./);
    expect(body.token_endpoint_auth_method).toBe("none");
  });

  it("refuses redirect URIs that are not on the server allowlist", async () => {
    const res = await req(makeApp(), "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["https://evil.example/callback"] }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_redirect_uri");
  });

  it("refuses loopback redirects when they are switched off", async () => {
    const app = makeApp({ config: testConfig({ ALLOW_LOOPBACK_REDIRECTS: "false" }) });
    const res = await req(app, "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://localhost:5555/callback"] }),
    });
    expect(res.status).toBe(400);
  });
});

describe("authorization flow", () => {
  it("issues tokens to an allowlisted account and they open the MCP endpoint", async () => {
    const app = makeApp();
    const flow = await authorize(app);
    expect(flow.html).toContain("claude.ai");
    expect(flow.back.origin + flow.back.pathname).toBe(CLAUDE_CALLBACK);
    expect(flow.back.searchParams.get("state")).toBe("xyz");
    expect(flow.back.searchParams.get("iss")).toBe(BASE);

    const res = await exchange(app, flow);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const tokens = (await res.json()) as { access_token: string; refresh_token: string; token_type: string };
    expect(tokens.token_type).toBe("Bearer");

    const list = await req(app, "/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(list.status).toBe(200);
    const text = await list.text();
    for (const name of ["site_snapshot", "ga_top_pages", "ga_traffic_sources", "ga_countries", "ga_run_report", "ga_metadata", "gsc_list_sites", "gsc_top_queries", "gsc_opportunities", "gsc_search_analytics"]) {
      expect(text).toContain(`"${name}"`);
    }
    expect(text).not.toMatch(/blog/i);
  });

  it("matches e-mail addresses case-insensitively", async () => {
    const app = makeApp();
    const flow = await authorize(app, { email: "SECOND@example.com" });
    expect(flow.back.searchParams.get("code")).toBeTruthy();
  });

  it("refuses accounts that are not allowlisted", async () => {
    const app = makeApp();
    const flow = await authorize(app, { email: "stranger@example.com" });
    expect(flow.back.searchParams.get("error")).toBe("access_denied");
    expect(flow.back.searchParams.get("code")).toBeNull();
  });

  it("rejects a wrong PKCE verifier", async () => {
    const app = makeApp();
    const flow = await authorize(app);
    const res = await exchange(app, flow, pkce().verifier);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_grant");
  });

  it("rejects a code presented with another redirect URI", async () => {
    const app = makeApp();
    const flow = await authorize(app);
    const res = await exchange(app, { ...flow, redirectUri: "http://localhost:1/callback" });
    expect(((await res.json()) as { error: string }).error).toBe("invalid_grant");
  });

  it("rotates refresh tokens and answers invalid_grant for garbage", async () => {
    const app = makeApp();
    const flow = await authorize(app);
    const first = (await (await exchange(app, flow)).json()) as { refresh_token: string };
    const refreshed = await req(app, "/token", form({ grant_type: "refresh_token", refresh_token: first.refresh_token, client_id: flow.clientId }));
    expect(refreshed.status).toBe(200);
    const second = (await refreshed.json()) as { refresh_token: string; access_token: string };
    expect(second.refresh_token).not.toBe(first.refresh_token);

    const bad = await req(app, "/token", form({ grant_type: "refresh_token", refresh_token: "nope" }));
    expect(((await bad.json()) as { error: string }).error).toBe("invalid_grant");
  });

  it("stops refreshing once the account is removed from ALLOWED_EMAILS", async () => {
    const app = makeApp();
    const flow = await authorize(app);
    const { refresh_token, access_token } = (await (await exchange(app, flow)).json()) as { refresh_token: string; access_token: string };

    const restricted = makeApp({ config: testConfig({ ALLOWED_EMAILS: "someone-else@example.com" }) });
    const res = await req(restricted, "/token", form({ grant_type: "refresh_token", refresh_token }));
    expect(((await res.json()) as { error: string }).error).toBe("invalid_grant");
    const mcp = await req(restricted, "/mcp", { method: "POST", headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" }, body: "{}" });
    expect(mcp.status).toBe(401);
  });

  it("invalidates everything when AUTH_SECRET changes", async () => {
    const app = makeApp();
    const flow = await authorize(app);
    const { access_token } = (await (await exchange(app, flow)).json()) as { access_token: string };
    const rotated = makeApp({ config: testConfig({ AUTH_SECRET: "another-secret-another-secret-another-secret" }) });
    const res = await req(rotated, "/mcp", { method: "POST", headers: { authorization: `Bearer ${access_token}`, "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
  });

  it("never redirects to an unregistered redirect URI", async () => {
    const app = makeApp();
    const { challenge } = pkce();
    const reg = (await (
      await req(app, "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [CLAUDE_CALLBACK] }) })
    ).json()) as { client_id: string };
    const res = await req(
      app,
      "/authorize?" +
        new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: "https://evil.example/cb", code_challenge: challenge, code_challenge_method: "S256" }),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
  });

  it("requires S256 PKCE", async () => {
    const app = makeApp();
    const reg = (await (
      await req(app, "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [CLAUDE_CALLBACK] }) })
    ).json()) as { client_id: string };
    const res = await req(app, "/authorize?" + new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: CLAUDE_CALLBACK }));
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location")!).searchParams.get("error")).toBe("invalid_request");
  });

  it("lets the user cancel on the consent page", async () => {
    const app = makeApp();
    const reg = (await (
      await req(app, "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ redirect_uris: [CLAUDE_CALLBACK] }) })
    ).json()) as { client_id: string };
    const html = await (
      await req(app, "/authorize?" + new URLSearchParams({ response_type: "code", client_id: reg.client_id, redirect_uri: CLAUDE_CALLBACK, code_challenge: pkce().challenge, code_challenge_method: "S256", state: "s" }))
    ).text();
    const request = /name="request" value="([^"]+)"/.exec(html)![1]!;
    const res = await req(app, "/authorize/confirm", form({ request, decision: "deny" }));
    const loc = new URL(res.headers.get("location")!);
    expect(loc.searchParams.get("error")).toBe("access_denied");
    expect(loc.searchParams.get("state")).toBe("s");
  });
});

describe("client ID metadata documents", () => {
  const CIMD_URL = "https://claude.ai/oauth/test-client-metadata";
  const cimdFetch = (doc: unknown) => (async (url: string | URL | Request) => {
    if (String(url) === CIMD_URL) return new Response(JSON.stringify(doc), { headers: { "content-type": "application/json" } });
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  it("accepts a CIMD client from an allowed host", async () => {
    const app = makeApp({ fetch: cimdFetch({ client_id: CIMD_URL, client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK] }) });
    const flow = await authorize(app, { clientId: CIMD_URL });
    const res = await exchange(app, flow);
    expect(res.status).toBe(200);
  });

  it("matches loopback redirects regardless of port", async () => {
    const app = makeApp({ fetch: cimdFetch({ client_id: CIMD_URL, redirect_uris: ["http://localhost/callback"] }) });
    const flow = await authorize(app, { clientId: CIMD_URL, redirectUri: "http://localhost:43123/callback" });
    expect(flow.back.port).toBe("43123");
    expect((await exchange(app, flow)).status).toBe(200);
  });

  it("refuses metadata documents whose client_id does not match", async () => {
    const app = makeApp({ fetch: cimdFetch({ client_id: "https://claude.ai/other", redirect_uris: [CLAUDE_CALLBACK] }) });
    await expect(authorize(app, { clientId: CIMD_URL })).rejects.toThrow(/no consent form: 400/);
  });

  it("does not fetch metadata from hosts that are not allowed", async () => {
    let fetched = false;
    const app = makeApp({
      fetch: (async () => {
        fetched = true;
        return new Response("{}");
      }) as typeof fetch,
    });
    await expect(authorize(app, { clientId: "https://evil.example/client" })).rejects.toThrow(/no consent form: 400/);
    expect(fetched).toBe(false);
  });
});
