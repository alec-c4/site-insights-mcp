import { createHash } from "node:crypto";
import { GoogleAuth } from "google-auth-library";

export const GOOGLE_DATA_SCOPES = [
  "https://www.googleapis.com/auth/analytics.readonly",
  "https://www.googleapis.com/auth/webmasters.readonly",
];

export type AccessTokenProvider = () => Promise<string>;

export class GoogleApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly api: "ga4" | "gsc",
  ) {
    super(message);
  }

  /** A short hint for the most common setup mistakes. */
  hint(): string | undefined {
    if (this.status === 403 || this.status === 401) {
      return this.api === "ga4"
        ? "Check that the Google Analytics Data API is enabled in the Google Cloud project and that the connected account can read this GA4 property."
        : "Check that the Search Console API is enabled in the Google Cloud project and that the connected account can read this Search Console property.";
    }
    if (this.status === 404) {
      return this.api === "ga4" ? "Check the GA4 property ID (a number, not the G-XXXX measurement ID)." : "Check the site URL, e.g. sc-domain:example.com or https://example.com/.";
    }
    return undefined;
  }
}

/** Optional: a service account (or any google-auth-library credentials JSON) with read-only scopes. */
export function serviceAccountTokenProvider(credentialsJson: string): AccessTokenProvider {
  let auth: GoogleAuth | undefined;
  return async () => {
    auth ??= new GoogleAuth({ credentials: JSON.parse(credentialsJson), scopes: GOOGLE_DATA_SCOPES });
    const token = await auth.getAccessToken();
    if (!token) throw new Error("Could not obtain a Google access token for the service account.");
    return token;
  };
}

export async function googleFetch<T>(
  api: "ga4" | "gsc",
  getToken: AccessTokenProvider,
  fetchImpl: typeof fetch,
  url: string,
  body?: unknown,
): Promise<T> {
  const token = await getToken();
  const res = await fetchImpl(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!res.ok) {
    const message = (json as { error?: { message?: string } }).error?.message ?? `HTTP ${res.status}`;
    throw new GoogleApiError(res.status, message, api);
  }
  return json as T;
}

/**
 * Caches Google access tokens per user refresh token, so a burst of tool calls
 * costs one token refresh. Keys are SHA-256 hashes, never the tokens themselves.
 */
export class UserTokenCache {
  private readonly entries = new Map<string, { token: string; expires: number }>();

  constructor(private readonly refresh: (refreshToken: string) => Promise<{ accessToken: string; expiresIn: number }>) {}

  provider(refreshToken: string): AccessTokenProvider {
    return async () => {
      const key = createHash("sha256").update(refreshToken).digest("base64url");
      const hit = this.entries.get(key);
      if (hit && hit.expires > Date.now()) return hit.token;
      const { accessToken, expiresIn } = await this.refresh(refreshToken);
      if (this.entries.size > 500) this.entries.clear();
      this.entries.set(key, { token: accessToken, expires: Date.now() + Math.max(expiresIn - 120, 30) * 1000 });
      return accessToken;
    };
  }
}
