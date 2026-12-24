# site-insights-mcp

A **read-only remote MCP server** with insights about your website, deployed to **Vercel** in a few minutes and connected to Claude (or any MCP client that supports OAuth). Today it reads **Google Analytics 4** and **Google Search Console**; the OAuth layer is separate from the data sources, so more sources can be added as modules.

Ask your agent which pages people read, where they come from, what they search for to find you, and which queries are one good page away from page one of Google.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Falec-c4%2Fsite-insights-mcp&env=AUTH_SECRET,GOOGLE_OAUTH_CLIENT_ID,GOOGLE_OAUTH_CLIENT_SECRET,ALLOWED_EMAILS,GA4_PROPERTY_ID,GSC_SITE_URL&envDescription=See%20.env.example%20for%20what%20each%20variable%20is&envLink=https%3A%2F%2Fgithub.com%2Falec-c4%2Fsite-insights-mcp%2Fblob%2Fmaster%2F.env.example)

- **Remote, not local:** one HTTPS endpoint, works from claude.ai, Claude Desktop, mobile and Claude Code.
- **Private by default:** the endpoint is public, the data is not. A built-in OAuth 2.1 server lets in only the Google accounts you list.
- **Your own access, read-only:** data is read with your Google account and read-only scopes (`analytics.readonly`, `webmasters.readonly`), and no tool writes anything.
- **No database:** every token is signed or encrypted with your `AUTH_SECRET`. Runs on Vercel's free tier.
- **Nothing private in the repo:** client secrets, property IDs and site URLs live only in environment variables.

## Tools

| Tool | What it answers |
| --- | --- |
| `site_snapshot` | One call for content planning: top pages, channels, sources, countries, top queries, rising pages and queries vs. the previous period, ranking opportunities. |
| `ga_top_pages` | Most viewed pages, users, average engagement time. |
| `ga_traffic_sources` | Sessions by channel, source / medium, source, referrer or campaign. |
| `ga_countries` | Visitors by country (optionally by language). |
| `ga_run_report` | Any GA4 Data API report: your dimensions, metrics, filters and sort. |
| `ga_metadata` | Dimension and metric names available on the property, custom ones included. |
| `gsc_list_sites` | Search Console properties your account can read. |
| `gsc_top_queries` | Queries with clicks, impressions, CTR and average position. |
| `gsc_opportunities` | Queries with impressions at positions 4 to 20 or low CTR, with the ranking page. |
| `gsc_search_analytics` | Any Search Console query: dimensions, filters, search type. |

Every tool takes either `days` (default 28) or `startDate` / `endDate`. GA4 periods end yesterday; Search Console periods end three days ago, because its data lags.

## How access works

```
Claude ──OAuth 2.1 + PKCE──▶ this server ──"Sign in with Google" (email + read-only analytics scopes)──▶ Google
                               │  allowlist check (ALLOWED_EMAILS)
                               ▼
                 your Google refresh token, encrypted inside the MCP tokens
                               ▼
                       GA4 Data API, Search Console API (read-only)
```

1. Claude finds the server's OAuth metadata (RFC 9728 / RFC 8414) and registers itself, either with a Client ID Metadata Document from an allowed host or with Dynamic Client Registration (RFC 7591).
2. You see a consent page, then sign in with Google and allow read-only access to Analytics and Search Console.
3. If your address is on `ALLOWED_EMAILS`, the client gets a one-hour access token bound to this server's `/mcp` URL and a 30-day refresh token. Refresh tokens rotate on every use.
4. Your Google refresh token is never stored on the server. It travels inside those tokens, encrypted with `AUTH_SECRET` (AES-256-GCM), so the MCP client holds it but cannot read it. The server turns it into short-lived Google access tokens when a tool runs.

Redirect URIs are allowlisted on the server, not only per client: by default only `https://claude.ai/api/mcp/auth_callback` and loopback addresses (for Claude Code) can receive a code.

**Revoking access:** remove an address from `ALLOWED_EMAILS` (its tokens stop working on the next request), change `AUTH_SECRET` to sign everyone out, or remove the app in your Google account's third-party access settings (the client is asked to sign in again).

**Trade-off of having no database:** an authorization code is valid for two minutes and protected by PKCE, but the server cannot remember that a code was already used, and an old refresh token keeps working until it expires. If you need strict one-time codes or per-session revocation, add a store (for example Redis from the Vercel Marketplace) in `src/oauth/server.ts`.

**Service account instead (optional):** if you set `GOOGLE_SERVICE_ACCOUNT_JSON`, data is read with that service account and sign-in asks Google only for your e-mail address. Note that GA4 and Search Console have been refusing to add new service accounts as users since spring 2026 ("This email doesn't match a Google Account"), so the default is your own account.

## Setup

You need a Google account that can read the GA4 property and the Search Console property, and a Vercel account.

### 1. Google Cloud project and APIs

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project (or pick one).
2. In **APIs & Services → Library**, enable **Google Analytics Data API** and **Google Search Console API**. If the search box does not find them by name, search for `analyticsdata.googleapis.com` and `searchconsole.googleapis.com`.

### 2. OAuth consent screen and client

1. **Google Auth Platform → Branding:** set an app name and support e-mail. Use `https://<your-deployment>/` as the home page and `https://<your-deployment>/privacy` as the privacy policy (both are served by this server). Branding verification needs a domain you can verify in Search Console, so it only passes on your own domain (for example `mcp.example.com` pointed at Vercel). A `*.vercel.app` address can't be verified; that's fine for the testing setup below.
2. **Audience:** user type **External**, keep the app in **Testing**, and add every Google account from `ALLOWED_EMAILS` under **Test users**. This is the simplest setup and needs no verification. The catch: Google expires the sign-in of a testing app after 7 days, so Claude asks you to connect again once a week.

   To avoid the weekly sign-in, serve the server from your own domain, pass branding verification and **Publish app** (*In production*). The app stays unverified for the sensitive scopes, so Google shows an "app isn't verified" screen once when you sign in: choose **Advanced → Go to … (unsafe)**. Unverified apps are limited to 100 users, which is plenty for personal use.
3. **Data Access → Add or remove scopes:** add `.../auth/analytics.readonly` and `.../auth/webmasters.readonly` (plus `openid` and `email`, which are there by default).
4. **Clients → Create client → Web application.** Add the authorized redirect URI `https://<your-deployment>/oauth/google/callback`. Copy the client ID and secret right away; the secret is shown only once.

### 3. Deploy to Vercel

Click **Deploy with Vercel** above, or import the repository in Vercel, and set the environment variables:

| Variable | Value |
| --- | --- |
| `AUTH_SECRET` | `openssl rand -base64 32` |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | from step 2 |
| `ALLOWED_EMAILS` | your Google address; several can be comma-separated |
| `GA4_PROPERTY_ID` | the numeric property ID (GA4 Admin → Property details), not `G-XXXX` |
| `GSC_SITE_URL` | `sc-domain:example.com` or `https://example.com/` |

Optional variables are described in [`.env.example`](.env.example). The production domain is detected automatically; set `PUBLIC_URL` if you use another domain.

Open `https://<your-deployment>/`: it should answer with the server name and its MCP URL.

### 4. Connect to Claude

**Settings → Connectors → Add custom connector**, paste `https://<your-deployment>/mcp`, then **Connect**, approve the consent page, sign in with an allowed Google account and allow read-only access. Leave the advanced OAuth client fields empty.

For Claude Code:

```bash
claude mcp add --transport http site-insights https://<your-deployment>/mcp
```

Then try: *"Use site_snapshot for the last 28 days and suggest five topics worth writing about."*

## Troubleshooting

- **"Access blocked: … has not completed the Google verification process"** when you sign in: the app is in *Testing* and your account is not in **Audience → Test users**. Add it and connect again.
- **"Your privacy policy page … does not have sufficient content"** in Branding: point the privacy policy at `https://<your-deployment>/privacy`, not at your site's home page.
- **Claude asks to connect again after a week:** expected for an app in *Testing*; see step 2 of the OAuth setup.
- **"This email doesn't match a Google Account"** when adding a service account to GA4 or Search Console: a known Google issue with new service accounts. Use the default setup with your own account.
- **Most page views show the path `/`:** the analytics tag on your site reports a stale address, not this server. A common cause is a tag manager running in a web worker (for example Partytown) on a site that changes pages without a full reload (Astro view transitions, single-page apps): the worker keeps the address of the first page. Load the tag on the main thread, or send the page address with each page view. To check, open DevTools → Network, filter by `collect`, follow a link on your site and look at the `dl` parameter of the new request.

## Local development

```bash
npm install
cp .env.example .env   # fill it in
node --env-file=.env --import tsx scripts/dev.ts   # http://localhost:3000/mcp
npm test               # unit and HTTP tests, no Google account needed
npm run typecheck
```

Locally the server uses `http://localhost:3000` as its issuer, so add `http://localhost:3000/oauth/google/callback` to the OAuth client's redirect URIs to sign in locally.

## Project layout

```
src/
  index.ts             Vercel entry: default-exported Hono app
  create-app.ts        routes, MCP handler and bearer token check
  config.ts            environment variables
  analytics.ts         reports: top pages, sources, opportunities, snapshot
  dates.ts             periods and previous-period comparison
  tools/index.ts       MCP tool definitions (zod schemas)
  google/              GA4 Data API and Search Console API over REST (one module per data source)
  oauth/               authorization server: metadata, DCR, CIMD, consent, Google sign-in, tokens
test/                  vitest suites with a fake Google API
scripts/dev.ts         local development server
```

## Adding a data source

1. Add an API client next to `src/google/` (or a new folder), taking an access-token provider and `fetch` so it can be tested with a fake.
2. Register its tools in `src/tools/`, marked read-only, with a zod input schema. Get API clients for the caller with `apisFor(ctx.http?.authInfo)`.
3. If it needs more Google scopes, add them to `GOOGLE_DATA_SCOPES` in `src/google/client.ts`; add its environment variables to `src/config.ts` and `.env.example`, and tests under `test/`.

## License

[MIT](LICENSE)
