import type { Config } from "../config.js";
import type { TokenService } from "./tokens.js";

/**
 * OAuth client handling. Two ways for a client to identify itself:
 *
 * 1. Client ID Metadata Documents (CIMD): the client_id is an HTTPS URL that
 *    serves the client's metadata. Only hosts in ALLOWED_CLIENT_ID_HOSTS are
 *    fetched, so the server never makes requests to arbitrary URLs.
 * 2. Dynamic Client Registration (DCR, RFC 7591): POST /register returns a
 *    client_id that is a signed JWT carrying the registered redirect URIs, so
 *    no storage is needed.
 *
 * Either way, every redirect URI must also be on this server's own allowlist.
 */

export interface ResolvedClient {
  clientId: string;
  clientName: string;
  redirectUris: string[];
  kind: "dcr" | "cimd";
}

export class ClientError extends Error {
  constructor(
    public readonly code: "invalid_client" | "invalid_client_metadata" | "invalid_redirect_uri" | "invalid_request",
    message: string,
  ) {
    super(message);
  }
}

const DCR_PREFIX = "dcr.";
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parseUrl(value: string): URL | undefined {
  try {
    return new URL(value);
  } catch {
    return undefined;
  }
}

export function isLoopback(uri: string): boolean {
  const u = parseUrl(uri);
  return !!u && u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname) && !u.username && !u.password && !u.hash;
}

function withoutPort(uri: string): string {
  const u = new URL(uri);
  u.port = "";
  return u.toString();
}

/** RFC 8252 7.3: loopback redirects match regardless of port. */
export function redirectMatches(requested: string, registered: string): boolean {
  if (requested === registered) return true;
  return isLoopback(requested) && isLoopback(registered) && withoutPort(requested) === withoutPort(registered);
}

export function isRedirectAllowedByServer(uri: string, config: Config): boolean {
  if (config.allowedRedirectUris.includes(uri)) return true;
  if (config.allowLoopbackRedirects && isLoopback(uri)) return true;
  return false;
}

export function displayHost(uri: string): string {
  return parseUrl(uri)?.host ?? uri;
}

interface ClientMetadataDocument {
  client_id?: unknown;
  client_name?: unknown;
  redirect_uris?: unknown;
}

export class ClientRegistry {
  private readonly cimdCache = new Map<string, { client: ResolvedClient; expires: number }>();

  constructor(
    private readonly config: Config,
    private readonly tokens: TokenService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** RFC 7591 registration. Returns the registration response body. */
  async register(body: unknown): Promise<Record<string, unknown>> {
    if (!body || typeof body !== "object") throw new ClientError("invalid_client_metadata", "Body must be a JSON object.");
    const meta = body as Record<string, unknown>;
    const redirectUris = meta.redirect_uris;
    if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10 || !redirectUris.every((u) => typeof u === "string")) {
      throw new ClientError("invalid_redirect_uri", "redirect_uris must be a non-empty array of strings.");
    }
    for (const uri of redirectUris) {
      if (!isRedirectAllowedByServer(uri, this.config)) {
        throw new ClientError("invalid_redirect_uri", `Redirect URI is not allowed by this server: ${uri}`);
      }
    }
    const authMethod = meta.token_endpoint_auth_method ?? "none";
    if (authMethod !== "none") {
      throw new ClientError("invalid_client_metadata", "Only public clients (token_endpoint_auth_method=none) are supported.");
    }
    const grantTypes = (meta.grant_types as unknown[] | undefined) ?? ["authorization_code", "refresh_token"];
    if (!Array.isArray(grantTypes) || !grantTypes.every((g) => g === "authorization_code" || g === "refresh_token")) {
      throw new ClientError("invalid_client_metadata", "Unsupported grant_types.");
    }
    const responseTypes = (meta.response_types as unknown[] | undefined) ?? ["code"];
    if (!Array.isArray(responseTypes) || !responseTypes.every((r) => r === "code")) {
      throw new ClientError("invalid_client_metadata", "Unsupported response_types.");
    }
    const clientName = typeof meta.client_name === "string" ? meta.client_name.slice(0, 100) : "MCP client";

    const clientId = DCR_PREFIX + (await this.tokens.sign({ n: clientName, r: redirectUris }, "dcr"));
    return {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: clientName,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }

  async resolve(clientId: string | undefined): Promise<ResolvedClient> {
    if (!clientId) throw new ClientError("invalid_request", "client_id is required.");
    if (clientId.startsWith(DCR_PREFIX)) return this.resolveDcr(clientId);
    if (clientId.startsWith("https://")) return this.resolveCimd(clientId);
    throw new ClientError("invalid_client", "Unknown client_id.");
  }

  private async resolveDcr(clientId: string): Promise<ResolvedClient> {
    let payload: { n?: unknown; r?: unknown };
    try {
      payload = await this.tokens.verifySigned(clientId.slice(DCR_PREFIX.length), "dcr");
    } catch {
      throw new ClientError("invalid_client", "Unknown client_id.");
    }
    const redirectUris = Array.isArray(payload.r) ? payload.r.filter((u): u is string => typeof u === "string") : [];
    return {
      clientId,
      clientName: typeof payload.n === "string" ? payload.n : "MCP client",
      redirectUris,
      kind: "dcr",
    };
  }

  private async resolveCimd(clientId: string): Promise<ResolvedClient> {
    const cached = this.cimdCache.get(clientId);
    if (cached && cached.expires > Date.now()) return cached.client;

    const url = parseUrl(clientId);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.hash || url.pathname === "/") {
      throw new ClientError("invalid_client", "Invalid client ID metadata document URL.");
    }
    if (!this.config.allowedClientIdHosts.includes(url.hostname.toLowerCase())) {
      throw new ClientError("invalid_client", `Client ID metadata host is not allowed: ${url.hostname}`);
    }

    let doc: ClientMetadataDocument;
    try {
      const res = await this.fetchImpl(clientId, {
        redirect: "error",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      if (text.length > 64 * 1024) throw new Error("document too large");
      doc = JSON.parse(text) as ClientMetadataDocument;
    } catch (err) {
      throw new ClientError("invalid_client", `Could not load client ID metadata document: ${(err as Error).message}`);
    }

    if (doc.client_id !== clientId) {
      throw new ClientError("invalid_client", "client_id in the metadata document does not match its URL.");
    }
    const redirectUris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((u): u is string => typeof u === "string") : [];
    const client: ResolvedClient = {
      clientId,
      clientName: typeof doc.client_name === "string" ? doc.client_name.slice(0, 100) : url.hostname,
      redirectUris,
      kind: "cimd",
    };
    this.cimdCache.set(clientId, { client, expires: Date.now() + 10 * 60 * 1000 });
    return client;
  }

  /** Throws unless redirectUri is registered for the client AND allowed by this server. */
  checkRedirect(client: ResolvedClient, redirectUri: string | undefined): string {
    if (!redirectUri) {
      if (client.redirectUris.length === 1 && !isLoopback(client.redirectUris[0]!)) return client.redirectUris[0]!;
      throw new ClientError("invalid_request", "redirect_uri is required.");
    }
    if (!client.redirectUris.some((r) => redirectMatches(redirectUri, r))) {
      throw new ClientError("invalid_redirect_uri", "redirect_uri is not registered for this client.");
    }
    if (!isRedirectAllowedByServer(redirectUri, this.config)) {
      throw new ClientError("invalid_redirect_uri", "redirect_uri is not allowed by this server.");
    }
    return redirectUri;
  }
}
