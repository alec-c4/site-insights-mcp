# site-insights-mcp

A **read-only remote MCP server** with insights about your website, deployed to **Vercel** in a few minutes and connected to Claude (or any MCP client that supports OAuth). Today it reads **Google Analytics 4** and **Google Search Console**; the OAuth layer is separate from the data sources, so more sources can be added as modules.

Ask your agent which pages people read, where they come from, what they search for to find you, and which queries are one good page away from page one of Google.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Falec-c4%2Fsite-insights-mcp&env=AUTH_SECRET,GOOGLE_OAUTH_CLIENT_ID,GOOGLE_OAUTH_CLIENT_SECRET,ALLOWED_EMAILS,GOOGLE_SERVICE_ACCOUNT_JSON,GA4_PROPERTY_ID,GSC_SITE_URL&envDescription=See%20.env.example%20for%20what%20each%20variable%20is&envLink=https%3A%2F%2Fgithub.com%2Falec-c4%2Fsite-insights-mcp%2Fblob%2Fmain%2F.env.example)

- **Remote, not local:** one HTTPS endpoint, works from claude.ai, Claude Desktop, mobile and Claude Code.
- **Private by default:** the endpoint is public, the data is not. A built-in OAuth 2.1 server lets in only the Google accounts you list.
- **Read-only twice over:** the Google service account has read-only scopes and read-only roles, and the server has no tool that writes anything.
- **No database:** every token is signed or encrypted with your `AUTH_SECRET`. Runs on Vercel's free tier.
- **Nothing private in the repo:** keys, property IDs and site URLs live only in environment variables.

## Tools

| Tool | What it answers |
| --- | --- |
| `site_snapshot` | One call for content planning: top pages, channels, sources, countries, top queries, rising pages and queries vs. the previous period, ranking opportunities. |
| `ga_top_pages` | Most viewed pages, users, average engagement time. |
| `ga_traffic_sources` | Sessions by channel, source / medium, source, referrer or campaign. |
| `ga_countries` | Visitors by country (optionally by language). |
| `ga_run_report` | Any GA4 Data API report: your dimensions, metrics, filters and sort. |
| `ga_metadata` | Dimension and metric names available on the property, custom ones included. |
| `gsc_list_sites` | Search Console properties the service account can read. |
| `gsc_top_queries` | Queries with clicks, impressions, CTR and average position. |
| `gsc_opportunities` | Queries with impressions at positions 4 to 20 or low CTR, with the ranking page. |
| `gsc_search_analytics` | Any Search Console query: dimensions, filters, search type. |

Every tool takes either `days` (default 28) or `startDate` / `endDate`. GA4 periods end yesterday; Search Console periods end three days ago, because its data lags.

## How access works

```
Claude ──OAuth 2.1 + PKCE──▶ this server ──"Sign in with Google" (openid email)──▶ Google
                               │  allowlist check (ALLOWED_EMAILS)
                               ▼
                       service account (read-only) ──▶ GA4 Data API, Search Console API
```

1. Claude finds the server's OAuth metadata (RFC 9728 / RFC 8414) and registers itself, either with a Client ID Metadata Document from an allowed host or with Dynamic Client Registration (RFC 7591).
2. You see a consent page, then sign in with Google. The server asks Google only for your e-mail address.
3. If the address is on `ALLOWED_EMAILS`, the client gets a one-hour access token bound to this server's `/mcp` URL and a 30-day refresh token. Refresh tokens rotate on every use.
4. Analytics data is read with a **separate service account**, so your personal Google token is never stored and never needs analytics scopes.

Redirect URIs are allowlisted on the server, not only per client: by default only `https://claude.ai/api/mcp/auth_callback` and loopback addresses (for Claude Code) can receive a code.

**Revoking access:** remove an address from `ALLOWED_EMAILS` (its tokens stop working on the next request), or change `AUTH_SECRET` to sign everyone out.

**Trade-off of having no database:** an authorization code is valid for two minutes and protected by PKCE, but the server cannot remember that a code was already used, and an old refresh token keeps working until it expires. If you need strict one-time codes or per-session revocation, add a store (for example Redis from the Vercel Marketplace) in `src/oauth/server.ts`.

## Setup

You need a Google account with access to the GA4 property and the Search Console property, and a Vercel account.

### 1. Google Cloud project and APIs

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project (or pick one).
2. In **APIs & Services → Library**, enable **Google Analytics Data API** and **Google Search Console API**.

### 2. Service account for reading data

1. **IAM & Admin → Service Accounts → Create service account.** No project roles are needed.
2. Open the account, **Keys → Add key → Create new key → JSON**. Keep the file safe; you will paste its contents into Vercel.
   If your organization blocks key creation (`iam.disableServiceAccountKeyCreation`), use a project outside that organization.
3. Copy the service account's e-mail address (`…@….iam.gserviceaccount.com`).
4. **GA4:** Admin → **Property access management** → **+** → add the service account e-mail with the **Viewer** role.
5. **Search Console:** Settings → **Users and permissions** → **Add user** → the service account e-mail with **Restricted** permission.

### 3. OAuth client for signing in

1. **Google Auth Platform → Branding:** set an app name and support e-mail.
2. **Audience:** user type **External**. Either **Publish app** (with only the `openid` and `email` scopes Google does not require verification) or keep it in testing and add your own address under **Test users**.
3. **Clients → Create client → Web application.** Add the authorized redirect URI `https://<your-deployment>/oauth/google/callback`. You can add it after the first deploy, once you know the domain.
4. Copy the client ID and secret.

### 4. Deploy to Vercel

Click **Deploy with Vercel** above, or import the repository in Vercel, and set the environment variables:

| Variable | Value |
| --- | --- |
| `AUTH_SECRET` | `openssl rand -base64 32` |
| `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` | from step 3 |
| `ALLOWED_EMAILS` | your Google address; several can be comma-separated |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | contents of the key file from step 2 |
| `GA4_PROPERTY_ID` | the numeric property ID (Admin → Property details), not `G-XXXX` |
| `GSC_SITE_URL` | `sc-domain:example.com` or `https://example.com/` |

Optional variables are described in [`.env.example`](.env.example). The production domain is detected automatically; set `PUBLIC_URL` if you use another domain.

Open `https://<your-deployment>/`: it should answer with the server name and its MCP URL.

### 5. Connect to Claude

**Settings → Connectors → Add custom connector**, paste `https://<your-deployment>/mcp`, then **Connect**, approve the consent page and sign in with an allowed Google account. Leave the advanced OAuth client fields empty.

For Claude Code:

```bash
claude mcp add --transport http analytics https://<your-deployment>/mcp
```

Then try: *"Use site_snapshot for the last 28 days and suggest five topics worth writing about."*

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
2. Register its tools in `src/tools/`, marked read-only, with a zod input schema.
3. Add its environment variables to `src/config.ts` and `.env.example`, and tests under `test/`.

Authentication, tokens and the allowlist need no changes.

## License

[MIT](LICENSE)
