/** Minimal server-rendered pages for the authorization flow. */

export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

export function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, -apple-system, sans-serif; }
  body { max-width: 40rem; margin: 10vh auto; padding: 0 1.25rem; line-height: 1.5; }
  .card { border: 1px solid color-mix(in srgb, currentColor 20%, transparent); border-radius: 12px; padding: 1.5rem; }
  h1 { font-size: 1.25rem; margin-top: 0; }
  code { font-size: .9em; }
  .actions { display: flex; gap: .75rem; margin-top: 1.25rem; }
  button { font: inherit; padding: .55rem 1rem; border-radius: 8px; border: 1px solid currentColor; background: transparent; color: inherit; cursor: pointer; }
  button.primary { background: #1a73e8; border-color: #1a73e8; color: #fff; }
  .muted { opacity: .7; font-size: .9em; }
</style>
</head>
<body><div class="card">${body}</div></body>
</html>`;
}

export function consentPage(params: { clientName: string; redirectHost: string; request: string; serverName: string }): string {
  return layout(
    `Authorize ${params.clientName}`,
    `<h1>Allow ${esc(params.clientName)} to read your analytics?</h1>
<p><strong>${esc(params.clientName)}</strong> wants read-only access to the Google Analytics and Search Console data exposed by <strong>${esc(params.serverName)}</strong>.</p>
<p class="muted">After you sign in with Google you will be sent back to <code>${esc(params.redirectHost)}</code>. Only allowlisted accounts can finish signing in.</p>
<form method="post" action="/authorize/confirm">
  <input type="hidden" name="request" value="${esc(params.request)}">
  <div class="actions">
    <button class="primary" type="submit" name="decision" value="allow">Continue with Google</button>
    <button type="submit" name="decision" value="deny">Cancel</button>
  </div>
</form>`,
  );
}

export function errorPage(title: string, message: string): string {
  return layout(title, `<h1>${esc(title)}</h1><p>${esc(message)}</p>`);
}
