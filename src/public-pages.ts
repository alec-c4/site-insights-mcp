import { esc, layout } from "./oauth/pages.js";

/**
 * Public pages: a home page and a privacy policy. Google requires both links on
 * the OAuth consent screen before the app can be published.
 */

export const SOURCE_URL = "https://github.com/alec-c4/site-insights-mcp";

export function homePage(params: { host: string; mcpUrl: string; contact?: string }): string {
  return layout(
    `site-insights-mcp on ${params.host}`,
    `<h1>site-insights-mcp</h1>
<p>A read-only <a href="https://modelcontextprotocol.io/">Model Context Protocol</a> server that lets an AI assistant such as Claude read website statistics from Google Analytics 4 and Google Search Console for the people who operate this deployment.</p>
<p><strong>MCP endpoint:</strong> <code>${esc(params.mcpUrl)}</code></p>
<p>Access is limited to the Google accounts the operator allows. The server only reads data and never changes anything in Google Analytics or Search Console.</p>
<p><a href="/privacy">Privacy policy</a> · <a href="${SOURCE_URL}">Source code</a>${params.contact ? ` · Contact: ${esc(params.contact)}` : ""}</p>`,
  );
}

export function privacyPage(params: { host: string; contact?: string }): string {
  const contact = params.contact
    ? `<p>Questions about this deployment: ${esc(params.contact)}.</p>`
    : `<p>Questions about this deployment go to its operator. Questions about the software can be raised in the <a href="${SOURCE_URL}/issues">project's issue tracker</a>.</p>`;
  return layout(
    "Privacy policy",
    `<h1>Privacy policy</h1>
<p class="muted">Applies to the site-insights-mcp deployment at ${esc(params.host)}. Last updated December 24, 2026.</p>

<h2>What this service does</h2>
<p>site-insights-mcp lets an AI assistant you connect (for example Claude) read statistics about websites you manage in Google Analytics 4 and Google Search Console. It is intended for the operator of this deployment and the Google accounts they explicitly allow.</p>

<h2>Google data we access</h2>
<ul>
  <li><strong>Your e-mail address</strong> (scopes <code>openid</code>, <code>email</code>), to check that your account is allowed to sign in.</li>
  <li><strong>Google Analytics data, read-only</strong> (<code>analytics.readonly</code>): reports such as page views, traffic sources and countries.</li>
  <li><strong>Search Console data, read-only</strong> (<code>webmasters.readonly</code>): the list of your properties and search performance such as queries, clicks, impressions and positions.</li>
</ul>
<p>The service cannot change, delete or create anything in your Google accounts.</p>

<h2>How the data is used</h2>
<p>Data is fetched only when the connected AI assistant calls a tool, and only to answer that request. It is returned to the assistant that made the request and is not used for any other purpose, including advertising, profiling or training of AI models.</p>

<h2>Storage</h2>
<p>The service has no database. Analytics and Search Console data is not stored. Your Google refresh token is not stored on the server: it is encrypted (AES-256-GCM) inside the access and refresh tokens issued to your MCP client, which cannot read it. Standard hosting logs (for example request time and status) are kept by the hosting provider, Vercel, under its own policies, and do not include analytics data.</p>

<h2>Sharing</h2>
<p>Google user data is not sold and is not shared with anyone other than the AI assistant you connected, which receives the answers to its own requests.</p>

<h2>Limited Use</h2>
<p>The use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements.</p>

<h2>Revoking access</h2>
<p>You can disconnect the connector in your AI assistant at any time, and remove this app's access in your Google Account under Security, Third-party apps and services. After that the service can no longer read your data.</p>

<h2>Contact</h2>
${contact}`,
  );
}
