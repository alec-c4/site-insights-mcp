/**
 * Runtime configuration, read from environment variables.
 * Nothing here is ever hard-coded: secrets, property IDs and site URLs
 * live only in the deployment environment.
 */

export interface Config {
  /** Public base URL of the deployment, without a trailing slash. Derived from the request when unset. */
  publicUrl?: string;
  /** Secret used to sign and encrypt every token this server issues. Rotating it revokes all sessions. */
  authSecret: string;
  /** Google OAuth client used only to sign the owner in (scopes: openid email). */
  googleClientId: string;
  googleClientSecret: string;
  /** Lower-cased e-mail addresses allowed to sign in. */
  allowedEmails: string[];
  /** Exact redirect URIs that OAuth clients may use. */
  allowedRedirectUris: string[];
  /** Whether loopback redirects (http://localhost:<any port>/..., http://127.0.0.1:<any port>/...) are allowed, e.g. for Claude Code. */
  allowLoopbackRedirects: boolean;
  /** Hosts allowed to serve Client ID Metadata Documents (CIMD). */
  allowedClientIdHosts: string[];
  /**
   * Optional service account credentials JSON. When set, data is read with the
   * service account; otherwise with the signed-in user's own Google account.
   */
  googleCredentialsJson?: string;
  /** Default GA4 property ID (numeric). */
  ga4PropertyId?: string;
  /** Default Search Console property, e.g. "sc-domain:example.com" or "https://example.com/". */
  gscSiteUrl?: string;
  /** Optional contact shown on the home and privacy pages. */
  privacyContact?: string;
  /** Lifetimes in seconds. */
  accessTokenTtl: number;
  refreshTokenTtl: number;
}

export const DEFAULT_REDIRECT_URIS = ["https://claude.ai/api/mcp/auth_callback"];
export const DEFAULT_CLIENT_ID_HOSTS = ["claude.ai"];

function list(value: string | undefined, fallback: string[] = []): string[] {
  if (!value) return fallback;
  return value
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function bool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function int(value: string | undefined, fallback: number): number {
  const n = value ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const missing: string[] = [];
  const need = (name: string) => {
    const v = env[name];
    if (!v) missing.push(name);
    return v ?? "";
  };

  const authSecret = need("AUTH_SECRET");
  const googleClientId = need("GOOGLE_OAUTH_CLIENT_ID");
  const googleClientSecret = need("GOOGLE_OAUTH_CLIENT_SECRET");
  const allowedEmails = list(env.ALLOWED_EMAILS).map((e) => e.toLowerCase());
  if (allowedEmails.length === 0) missing.push("ALLOWED_EMAILS");

  if (missing.length > 0) {
    throw new ConfigError(`Missing required environment variables: ${missing.join(", ")}`);
  }
  if (authSecret.length < 32) {
    throw new ConfigError("AUTH_SECRET must be at least 32 characters long (use `openssl rand -base64 32`).");
  }

  const vercelUrl = env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : undefined;
  const publicUrl = (env.PUBLIC_URL || vercelUrl)?.replace(/\/+$/, "");

  return {
    publicUrl,
    authSecret,
    googleClientId,
    googleClientSecret,
    allowedEmails,
    allowedRedirectUris: list(env.ALLOWED_REDIRECT_URIS, DEFAULT_REDIRECT_URIS),
    allowLoopbackRedirects: bool(env.ALLOW_LOOPBACK_REDIRECTS, true),
    allowedClientIdHosts: list(env.ALLOWED_CLIENT_ID_HOSTS, DEFAULT_CLIENT_ID_HOSTS).map((h) => h.toLowerCase()),
    googleCredentialsJson: env.GOOGLE_SERVICE_ACCOUNT_JSON || undefined,
    ga4PropertyId: env.GA4_PROPERTY_ID?.replace(/^properties\//, "") || undefined,
    gscSiteUrl: env.GSC_SITE_URL || undefined,
    privacyContact: env.PRIVACY_CONTACT || undefined,
    accessTokenTtl: int(env.ACCESS_TOKEN_TTL_SECONDS, 3600),
    refreshTokenTtl: int(env.REFRESH_TOKEN_TTL_SECONDS, 30 * 24 * 3600),
  };
}
