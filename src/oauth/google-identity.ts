import { createRemoteJWKSet, jwtVerify } from "jose";
import { GOOGLE_DATA_SCOPES } from "../google/client.js";

/**
 * "Sign in with Google". It tells the server who is authorizing a client and,
 * unless a service account is configured, also obtains a read-only Google
 * refresh token for Analytics and Search Console. That refresh token is never
 * stored on the server: it travels encrypted inside the tokens this server
 * issues to the MCP client.
 */

export class GoogleGrantRevokedError extends Error {}

export interface GoogleSignIn {
  email: string;
  /** Present when data scopes were requested. */
  refreshToken?: string;
  scopes: string[];
}

export interface GoogleIdentity {
  authorizationUrl(params: { redirectUri: string; state: string; nonce: string }): string;
  /** Exchanges the code, verifies the ID token and returns the user's e-mail and Google tokens. */
  signIn(params: { code: string; redirectUri: string; nonce: string }): Promise<GoogleSignIn>;
  /** Exchanges a Google refresh token for an access token. Throws GoogleGrantRevokedError if access was revoked. */
  refresh(refreshToken: string): Promise<{ accessToken: string; expiresIn: number }>;
}

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export function createGoogleIdentity(opts: {
  clientId: string;
  clientSecret: string;
  /** Request read-only Analytics and Search Console access for the signed-in user. */
  requestDataAccess: boolean;
  fetchImpl?: typeof fetch;
}): GoogleIdentity {
  const { clientId, clientSecret, requestDataAccess } = opts;
  const fetchImpl = opts.fetchImpl ?? fetch;

  const tokenRequest = async (params: Record<string, string>) => {
    const res = await fetchImpl(GOOGLE_TOKEN, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
      signal: AbortSignal.timeout(8000),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { ok: res.ok, body };
  };

  return {
    authorizationUrl({ redirectUri, state, nonce }) {
      const url = new URL(GOOGLE_AUTH);
      const scope = ["openid", "email", ...(requestDataAccess ? GOOGLE_DATA_SCOPES : [])].join(" ");
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope,
        state,
        nonce,
        // A refresh token is only returned with offline access and a fresh consent.
        ...(requestDataAccess ? { access_type: "offline", prompt: "consent select_account" } : { prompt: "select_account" }),
      }).toString();
      return url.toString();
    },

    async signIn({ code, redirectUri, nonce }) {
      const { ok, body } = await tokenRequest({ code, redirect_uri: redirectUri, grant_type: "authorization_code" });
      if (!ok || typeof body.id_token !== "string") {
        throw new Error(`Google token exchange failed: ${String(body.error ?? "no id_token")}`);
      }
      const { payload } = await jwtVerify(body.id_token, GOOGLE_JWKS, {
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: clientId,
      });
      if (payload.nonce !== nonce) throw new Error("Google ID token nonce mismatch");
      if (payload.email_verified !== true || typeof payload.email !== "string") {
        throw new Error("Google account e-mail is not verified");
      }
      const scopes = typeof body.scope === "string" ? body.scope.split(" ") : [];
      const refreshToken = typeof body.refresh_token === "string" ? body.refresh_token : undefined;
      if (requestDataAccess && !refreshToken) throw new Error("Google did not return a refresh token");
      return { email: payload.email.toLowerCase(), refreshToken, scopes };
    },

    async refresh(refreshToken) {
      const { ok, body } = await tokenRequest({ refresh_token: refreshToken, grant_type: "refresh_token" });
      if (!ok || typeof body.access_token !== "string") {
        if (body.error === "invalid_grant") throw new GoogleGrantRevokedError("Google access was revoked or expired. Reconnect the connector.");
        throw new Error(`Google token refresh failed: ${String(body.error ?? "unknown error")}`);
      }
      return { accessToken: body.access_token, expiresIn: typeof body.expires_in === "number" ? body.expires_in : 3600 };
    },
  };
}
