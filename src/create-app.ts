import { Hono } from "hono";
import { createMcpHandler, withMcpAuth } from "mcp-handler";
import type { AuthInfo } from "@modelcontextprotocol/server";
import type { Config } from "./config.js";
import { serviceAccountTokenProvider, UserTokenCache, type AccessTokenProvider } from "./google/client.js";
import { Ga4Api } from "./google/ga4.js";
import { GscApi } from "./google/gsc.js";
import { ClientRegistry } from "./oauth/clients.js";
import { createGoogleIdentity, type GoogleIdentity } from "./oauth/google-identity.js";
import { baseUrl, MCP_PATH, oauthRoutes, resourceUrl, SCOPE } from "./oauth/server.js";
import { TokenService } from "./oauth/tokens.js";
import { registerTools } from "./tools/index.js";
import { homePage, privacyPage } from "./public-pages.js";

export const SERVER_NAME = "site-insights-mcp";
export const SERVER_VERSION = "0.1.0";

export interface AppDeps {
  config: Config;
  /** Overrides for tests. */
  google?: GoogleIdentity;
  /** Replaces the service account provider (tests). */
  serviceAccountToken?: AccessTokenProvider;
  fetch?: typeof fetch;
}

export function createApp(deps: AppDeps): Hono {
  const { config } = deps;
  const fetchImpl = deps.fetch ?? fetch;
  const google =
    deps.google ??
    createGoogleIdentity({
      clientId: config.googleClientId,
      clientSecret: config.googleClientSecret,
      requestDataAccess: !config.googleCredentialsJson,
      fetchImpl,
    });

  // Data is read either with an optional service account or with the user's own Google account.
  const serviceAccount = deps.serviceAccountToken ?? (config.googleCredentialsJson ? serviceAccountTokenProvider(config.googleCredentialsJson) : undefined);
  const userTokens = new UserTokenCache((refreshToken) => google.refresh(refreshToken));
  const apisFor = (authInfo?: AuthInfo) => {
    const grt = authInfo?.extra?.googleRefreshToken;
    const provider: AccessTokenProvider =
      serviceAccount ??
      (typeof grt === "string"
        ? userTokens.provider(grt)
        : async () => {
            throw new Error("This session has no Google access. Disconnect and reconnect the connector.");
          });
    return { ga: new Ga4Api(provider, fetchImpl), gsc: new GscApi(provider, fetchImpl) };
  };

  const tokenServices = new Map<string, TokenService>();
  const tokens = (issuer: string) => {
    let service = tokenServices.get(issuer);
    if (!service) tokenServices.set(issuer, (service = new TokenService(config.authSecret, issuer)));
    return service;
  };
  const registries = new WeakMap<TokenService, ClientRegistry>();
  const clients = (t: TokenService) => {
    let registry = registries.get(t);
    if (!registry) registries.set(t, (registry = new ClientRegistry(config, t, fetchImpl)));
    return registry;
  };

  const app = new Hono();

  app.get("/", (c) => {
    const base = baseUrl(config, c.req.raw);
    const info = {
      name: SERVER_NAME,
      version: SERVER_VERSION,
      description: "Read-only MCP server for Google Analytics 4 and Google Search Console.",
      mcp: base + MCP_PATH,
    };
    if ((c.req.header("accept") ?? "").includes("text/html")) {
      return c.html(homePage({ host: new URL(base).host, mcpUrl: info.mcp, contact: config.privacyContact }));
    }
    return c.json(info);
  });

  app.get("/privacy", (c) => c.html(privacyPage({ host: new URL(baseUrl(config, c.req.raw)).host, contact: config.privacyContact })));

  app.route(
    "/",
    oauthRoutes({
      config,
      tokens,
      clients,
      google,
    }),
  );

  const mcp = createMcpHandler(
    (server) => registerTools(server, { apisFor, defaultPropertyId: config.ga4PropertyId, defaultSiteUrl: config.gscSiteUrl }),
    {
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions:
        "Read-only access to one website's Google Analytics 4 and Search Console data. " +
        "Start with site_snapshot for an overview; use the ga_* and gsc_* tools for detail.",
    },
  );

  const verifyToken = async (req: Request, bearer?: string): Promise<AuthInfo | undefined> => {
    if (!bearer) return undefined;
    const resource = resourceUrl(config, req);
    try {
      const claims = await tokens(baseUrl(config, req)).verifyAccessToken(bearer, resource);
      if (!config.allowedEmails.includes(claims.sub)) return undefined;
      return {
        token: bearer,
        clientId: claims.client_id,
        scopes: claims.scope.split(" ").filter(Boolean),
        expiresAt: claims.exp,
        resource: new URL(resource),
        extra: { email: claims.sub, ...(claims.grt ? { googleRefreshToken: claims.grt } : {}) },
      };
    } catch {
      return undefined;
    }
  };

  app.all(MCP_PATH, (c) =>
    withMcpAuth(mcp, verifyToken, {
      required: true,
      requiredScopes: [SCOPE],
      resourceMetadataPath: `/.well-known/oauth-protected-resource${MCP_PATH}`,
      resourceUrl: config.publicUrl,
    })(c.req.raw),
  );

  return app;
}
