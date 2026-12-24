import { createHash, randomBytes } from "node:crypto";
import { createApp } from "../src/create-app.js";
import { loadConfig } from "../src/config.js";
import { GoogleGrantRevokedError, type GoogleIdentity } from "../src/oauth/google-identity.js";

export const BASE = "https://mcp.example.com";
export const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
export const OWNER = "owner@example.com";

export function testConfig(overrides: Record<string, string> = {}) {
  return loadConfig({
    PUBLIC_URL: BASE,
    AUTH_SECRET: "test-secret-test-secret-test-secret-0123456789",
    GOOGLE_OAUTH_CLIENT_ID: "google-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "google-secret",
    ALLOWED_EMAILS: `${OWNER}, Second@Example.com`,
    GA4_PROPERTY_ID: "123456",
    GSC_SITE_URL: "sc-domain:example.com",
    ...overrides,
  });
}

/** Google refresh tokens that the fake treats as revoked. */
export const revokedGoogleTokens = new Set<string>();

/**
 * A fake Google sign-in: the "code" is the e-mail address to sign in as. The
 * user's Google refresh token is "grt-<email>", and its access token "gat-<email>".
 */
export const fakeGoogle: GoogleIdentity = {
  authorizationUrl: ({ redirectUri, state, nonce }) =>
    `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ redirect_uri: redirectUri, state, nonce })}`,
  signIn: async ({ code }) => ({ email: code.toLowerCase(), refreshToken: `grt-${code.toLowerCase()}`, scopes: [] }),
  refresh: async (refreshToken) => {
    if (revokedGoogleTokens.has(refreshToken)) throw new GoogleGrantRevokedError("revoked");
    return { accessToken: refreshToken.replace(/^grt-/, "gat-"), expiresIn: 3600 };
  },
};

export function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function makeApp(opts: { fetch?: typeof fetch; config?: ReturnType<typeof testConfig>; serviceAccount?: boolean } = {}) {
  return createApp({
    config: opts.config ?? testConfig(),
    google: fakeGoogle,
    ...(opts.serviceAccount ? { serviceAccountToken: async () => "service-account-token" } : {}),
    fetch: opts.fetch ?? (async () => new Response("{}", { status: 404 })),
  });
}

export type App = ReturnType<typeof makeApp>;

export const req = (app: App, path: string, init?: RequestInit) => app.request(BASE + path, init);

export function form(data: Record<string, string>): RequestInit {
  return { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data).toString() };
}

/** Runs the whole authorization flow and returns the token response. */
export async function authorize(app: App, opts: { email?: string; clientId?: string; redirectUri?: string } = {}) {
  const redirectUri = opts.redirectUri ?? CLAUDE_CALLBACK;
  let clientId = opts.clientId;
  if (!clientId) {
    const reg = await req(app, "/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [redirectUri] }),
    });
    clientId = ((await reg.json()) as { client_id: string }).client_id;
  }
  const { verifier, challenge } = pkce();
  const authz = await req(
    app,
    "/authorize?" +
      new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state: "xyz",
        resource: `${BASE}/mcp`,
      }),
  );
  const html = await authz.text();
  const request = /name="request" value="([^"]+)"/.exec(html)?.[1];
  if (!request) throw new Error(`no consent form: ${authz.status} ${html.slice(0, 200)}`);

  const confirm = await req(app, "/authorize/confirm", form({ request, decision: "allow" }));
  const googleUrl = new URL(confirm.headers.get("location")!);
  const state = googleUrl.searchParams.get("state")!;

  const callback = await req(app, `/oauth/google/callback?${new URLSearchParams({ code: opts.email ?? OWNER, state })}`);
  const back = new URL(callback.headers.get("location")!);
  return { clientId, redirectUri, verifier, back, html };
}

export async function exchange(app: App, flow: Awaited<ReturnType<typeof authorize>>, verifier = flow.verifier) {
  return req(
    app,
    "/token",
    form({
      grant_type: "authorization_code",
      code: flow.back.searchParams.get("code") ?? "",
      client_id: flow.clientId,
      redirect_uri: flow.redirectUri,
      code_verifier: verifier,
      resource: `${BASE}/mcp`,
    }),
  );
}
