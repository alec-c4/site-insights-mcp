import { createRemoteJWKSet, jwtVerify } from "jose";

/**
 * "Sign in with Google", used only to learn who is authorizing a client.
 * Requests just `openid email`, which Google treats as non-sensitive, so the
 * OAuth consent screen can be published without Google's app verification.
 * Analytics data is read with a separate service account, never with this token.
 */

export interface GoogleIdentity {
  authorizationUrl(params: { redirectUri: string; state: string; nonce: string }): string;
  /** Exchanges the code and returns the verified e-mail address of the user. */
  signIn(params: { code: string; redirectUri: string; nonce: string }): Promise<{ email: string }>;
}

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export function createGoogleIdentity(
  clientId: string,
  clientSecret: string,
  fetchImpl: typeof fetch = fetch,
): GoogleIdentity {
  return {
    authorizationUrl({ redirectUri, state, nonce }) {
      const url = new URL(GOOGLE_AUTH);
      url.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email",
        state,
        nonce,
        prompt: "select_account",
      }).toString();
      return url.toString();
    },

    async signIn({ code, redirectUri, nonce }) {
      const res = await fetchImpl(GOOGLE_TOKEN, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
          grant_type: "authorization_code",
        }),
        signal: AbortSignal.timeout(8000),
      });
      const body = (await res.json().catch(() => ({}))) as { id_token?: string; error?: string };
      if (!res.ok || !body.id_token) {
        throw new Error(`Google token exchange failed: ${body.error ?? res.status}`);
      }
      const { payload } = await jwtVerify(body.id_token, GOOGLE_JWKS, {
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: clientId,
      });
      if (payload.nonce !== nonce) throw new Error("Google ID token nonce mismatch");
      if (payload.email_verified !== true || typeof payload.email !== "string") {
        throw new Error("Google account e-mail is not verified");
      }
      return { email: payload.email.toLowerCase() };
    },
  };
}
