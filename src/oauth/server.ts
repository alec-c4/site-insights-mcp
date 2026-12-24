import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { generateProtectedResourceMetadata, getPublicOrigin } from "mcp-handler";
import type { Config } from "../config.js";
import { ClientError, ClientRegistry, displayHost, type ResolvedClient } from "./clients.js";
import { GoogleGrantRevokedError, type GoogleIdentity } from "./google-identity.js";
import { consentPage, errorPage } from "./pages.js";
import { isValidChallenge, verifyPkce } from "./pkce.js";
import type { TokenService } from "./tokens.js";

export const SCOPE = "analytics:read";
export const MCP_PATH = "/mcp";
export const GOOGLE_CALLBACK_PATH = "/oauth/google/callback";

const AUTHZ_REQUEST_TTL = 10 * 60;
const CODE_TTL = 120;

export interface OAuthDeps {
  config: Config;
  tokens: (issuer: string) => TokenService;
  clients: (tokens: TokenService) => ClientRegistry;
  google: GoogleIdentity;
}

/** The public base URL: PUBLIC_URL / production URL when set, otherwise derived from the request. */
export function baseUrl(config: Config, req: Request): string {
  return config.publicUrl ?? getPublicOrigin(req);
}

export function resourceUrl(config: Config, req: Request): string {
  return baseUrl(config, req) + MCP_PATH;
}

interface PendingRequest {
  cid: string;
  ru: string;
  cc: string;
  st?: string;
}

function redirectWith(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.toString();
}

function tokenError(c: Context, error: string, description: string, status: 400 | 401 = 400) {
  c.header("Cache-Control", "no-store");
  return c.json({ error, error_description: description }, status);
}

async function form(c: Context): Promise<Record<string, string | undefined>> {
  const type = c.req.header("content-type") ?? "";
  if (type.includes("application/json")) {
    const json = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(json).map(([k, v]) => [k, typeof v === "string" ? v : undefined]));
  }
  const body = await c.req.parseBody();
  return Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === "string" ? v : undefined]));
}

export function oauthRoutes(deps: OAuthDeps): Hono {
  const { config, google } = deps;
  const app = new Hono();

  const ctx = (c: Context) => {
    const issuer = baseUrl(config, c.req.raw);
    const tokens = deps.tokens(issuer);
    return { issuer, resource: issuer + MCP_PATH, tokens, clients: deps.clients(tokens) };
  };

  const publicCors = cors({ origin: "*", allowMethods: ["GET", "POST", "OPTIONS"], allowHeaders: ["content-type", "authorization", "mcp-protocol-version"] });
  app.use("/.well-known/*", publicCors);
  app.use("/register", publicCors);
  app.use("/token", publicCors);

  const protectedResource = (c: Context) => {
    const { issuer, resource } = ctx(c);
    return c.json(
      generateProtectedResourceMetadata({
        authServerUrls: [issuer],
        resourceUrl: resource,
        additionalMetadata: {
          scopes_supported: [SCOPE],
          resource_name: "Google Analytics & Search Console (read-only)",
          bearer_methods_supported: ["header"],
        },
      }),
    );
  };
  app.get("/.well-known/oauth-protected-resource", protectedResource);
  app.get(`/.well-known/oauth-protected-resource${MCP_PATH}`, protectedResource);

  const authServerMetadata = (c: Context) => {
    const { issuer } = ctx(c);
    return c.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`,
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [SCOPE, "offline_access"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  };
  app.get("/.well-known/oauth-authorization-server", authServerMetadata);
  app.get(`/.well-known/oauth-authorization-server${MCP_PATH}`, authServerMetadata);

  app.post("/register", async (c) => {
    const { clients } = ctx(c);
    const body = await c.req.json().catch(() => undefined);
    try {
      return c.json(await clients.register(body), 201);
    } catch (err) {
      if (err instanceof ClientError) return c.json({ error: err.code, error_description: err.message }, 400);
      throw err;
    }
  });

  app.get("/authorize", async (c) => {
    const { issuer, resource, tokens, clients } = ctx(c);
    const q = c.req.query();

    let client: ResolvedClient;
    let redirectUri: string;
    try {
      client = await clients.resolve(q.client_id);
      redirectUri = clients.checkRedirect(client, q.redirect_uri);
    } catch (err) {
      // Never redirect to an unverified URI (RFC 6749 4.1.2.1).
      const message = err instanceof ClientError ? err.message : "Invalid authorization request.";
      return c.html(errorPage("Authorization request rejected", message), 400);
    }

    const fail = (error: string, description: string) =>
      c.redirect(redirectWith(redirectUri, { error, error_description: description, state: q.state, iss: issuer }));

    if (q.response_type !== "code") return fail("unsupported_response_type", "Only response_type=code is supported.");
    if (q.code_challenge_method !== "S256" || !isValidChallenge(q.code_challenge)) {
      return fail("invalid_request", "PKCE with code_challenge_method=S256 is required.");
    }
    if (q.resource && q.resource.replace(/\/+$/, "") !== resource) {
      return fail("invalid_target", "Unknown resource.");
    }

    const pending: PendingRequest = { cid: client.clientId, ru: redirectUri, cc: q.code_challenge, st: q.state };
    const request = await tokens.seal({ ...pending }, "authz_request", AUTHZ_REQUEST_TTL);
    c.header("X-Frame-Options", "DENY");
    // form-action also governs the redirect that follows the form post (to Google, or back to the client on Cancel).
    c.header("Content-Security-Policy", `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com ${new URL(redirectUri).origin}; frame-ancestors 'none'`);
    return c.html(consentPage({ clientName: client.clientName, redirectHost: displayHost(redirectUri), request, serverName: new URL(issuer).host }));
  });

  app.post("/authorize/confirm", async (c) => {
    const { issuer, tokens } = ctx(c);
    const body = await form(c);
    let pending: PendingRequest;
    try {
      pending = await tokens.unseal<PendingRequest & Record<string, unknown>>(body.request ?? "", "authz_request");
    } catch {
      return c.html(errorPage("Request expired", "Start the connection again from your MCP client."), 400);
    }
    if (body.decision !== "allow") {
      return c.redirect(redirectWith(pending.ru, { error: "access_denied", state: pending.st, iss: issuer }));
    }
    const nonce = crypto.randomUUID();
    const state = await tokens.seal({ cid: pending.cid, ru: pending.ru, cc: pending.cc, st: pending.st, nonce }, "google_state", AUTHZ_REQUEST_TTL);
    return c.redirect(google.authorizationUrl({ redirectUri: issuer + GOOGLE_CALLBACK_PATH, state, nonce }));
  });

  app.get(GOOGLE_CALLBACK_PATH, async (c) => {
    const { issuer, tokens } = ctx(c);
    const q = c.req.query();
    let pending: PendingRequest & { nonce: string };
    try {
      pending = await tokens.unseal<PendingRequest & { nonce: string } & Record<string, unknown>>(q.state ?? "", "google_state");
    } catch {
      return c.html(errorPage("Request expired", "Start the connection again from your MCP client."), 400);
    }
    if (q.error || !q.code) {
      return c.redirect(redirectWith(pending.ru, { error: "access_denied", state: pending.st, iss: issuer }));
    }

    let email: string;
    let googleRefreshToken: string | undefined;
    try {
      ({ email, refreshToken: googleRefreshToken } = await google.signIn({ code: q.code, redirectUri: issuer + GOOGLE_CALLBACK_PATH, nonce: pending.nonce }));
    } catch (err) {
      console.error("Google sign-in failed:", (err as Error).message);
      return c.redirect(redirectWith(pending.ru, { error: "access_denied", error_description: "Google sign-in failed.", state: pending.st, iss: issuer }));
    }
    if (!config.allowedEmails.includes(email)) {
      console.warn("Sign-in refused for an account that is not on ALLOWED_EMAILS");
      return c.redirect(redirectWith(pending.ru, { error: "access_denied", error_description: "This account is not allowed.", state: pending.st, iss: issuer }));
    }

    const code = await tokens.seal(
      { cid: pending.cid, ru: pending.ru, cc: pending.cc, sub: email, sc: SCOPE, ...(googleRefreshToken ? { grt: googleRefreshToken } : {}) },
      "code",
      CODE_TTL,
    );
    return c.redirect(redirectWith(pending.ru, { code, state: pending.st, iss: issuer }));
  });

  app.post("/token", async (c) => {
    const { resource, tokens } = ctx(c);
    const body = await form(c);

    const issue = async (sub: string, clientId: string, grt?: string) => {
      const accessToken = await tokens.signAccessToken({ sub, client_id: clientId, scope: SCOPE, grt }, resource, config.accessTokenTtl);
      const refreshToken = await tokens.seal({ sub, cid: clientId, sc: SCOPE, ...(grt ? { grt } : {}) }, "refresh", config.refreshTokenTtl);
      c.header("Cache-Control", "no-store");
      c.header("Pragma", "no-cache");
      return c.json({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: config.accessTokenTtl,
        refresh_token: refreshToken,
        scope: SCOPE,
      });
    };

    if (body.resource && body.resource.replace(/\/+$/, "") !== resource) {
      return tokenError(c, "invalid_target", "Unknown resource.");
    }

    if (body.grant_type === "authorization_code") {
      let code: { cid: string; ru: string; cc: string; sub: string; grt?: string };
      try {
        code = await tokens.unseal<typeof code & Record<string, unknown>>(body.code ?? "", "code");
      } catch {
        return tokenError(c, "invalid_grant", "Authorization code is invalid or expired.");
      }
      if (body.client_id && body.client_id !== code.cid) return tokenError(c, "invalid_grant", "Code was issued to another client.");
      if (body.redirect_uri !== code.ru) return tokenError(c, "invalid_grant", "redirect_uri does not match.");
      if (!verifyPkce(body.code_verifier, code.cc)) return tokenError(c, "invalid_grant", "PKCE verification failed.");
      if (!config.allowedEmails.includes(code.sub)) return tokenError(c, "invalid_grant", "Account is no longer allowed.");
      return issue(code.sub, code.cid, code.grt);
    }

    if (body.grant_type === "refresh_token") {
      let refresh: { sub: string; cid: string; grt?: string };
      try {
        refresh = await tokens.unseal<typeof refresh & Record<string, unknown>>(body.refresh_token ?? "", "refresh");
      } catch {
        return tokenError(c, "invalid_grant", "Refresh token is invalid or expired.");
      }
      if (body.client_id && body.client_id !== refresh.cid) return tokenError(c, "invalid_grant", "Refresh token was issued to another client.");
      if (!config.allowedEmails.includes(refresh.sub)) return tokenError(c, "invalid_grant", "Account is no longer allowed.");
      if (refresh.grt) {
        // If the user revoked Google access, make the client sign in again instead of failing every tool call.
        try {
          await google.refresh(refresh.grt);
        } catch (err) {
          if (err instanceof GoogleGrantRevokedError) return tokenError(c, "invalid_grant", "Google access was revoked. Sign in again.");
          console.warn("Could not check Google access during refresh:", (err as Error).message);
        }
      }
      return issue(refresh.sub, refresh.cid, refresh.grt);
    }

    return tokenError(c, "unsupported_grant_type", "Supported grant types: authorization_code, refresh_token.");
  });

  return app;
}
