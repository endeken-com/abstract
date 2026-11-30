import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const STYLE = `
  body { font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; max-width: 34rem; margin: 3rem auto; padding: 0 1.25rem; color: #1d1d1f; }
  h1 { font-size: 1.35rem; margin-bottom: .25rem; } .muted { color: #6e6e73; } .warn { color: #b25000; } .error { color: #c62828; }
  .card { border: 1px solid #d2d2d7; border-radius: 10px; padding: .75rem 1rem; margin: 1rem 0; }
  .card p { margin: .35rem 0; } ol { padding-left: 1.25rem; } li { margin: .2rem 0; }
  input[name=code] { font: 1.4rem ui-monospace, Menlo, monospace; letter-spacing: .15em; text-transform: uppercase; width: 11ch; padding: .3rem .5rem; }
  button { font: inherit; padding: .45rem 1rem; margin-right: .5rem; }
  @media (prefers-color-scheme: dark) { body { background: #1c1c1e; color: #f5f5f7; } .muted { color: #a1a1a6; } .card { border-color: #3a3a3c; } }`;

/**
 * The authorize page (ABS-218, ABS-220): who is asking, where the tokens go,
 * and a field for the connection code your Mac shows. The decision itself is
 * made on the Mac, which picks the projects. No scripts and no framing; every
 * value from the client is escaped.
 */
export function codePage(details: ConsentDescription, handle: string, error?: string): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by <strong>${escape(details.clientDomain)}</strong>.`
    : 'This app named itself, so its name is not verified.';
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect ${name} to Abstract</title><style>${STYLE}</style>
<h1>Connect ${name} to Abstract</h1>
<p class="muted">Abstract is the app on your Mac where your coding agents run.</p>
<div class="card">
  <p>${origin}</p>
  <p>Access will be sent to <strong>${escape(details.redirectHost)}</strong>.</p>
  ${details.redirectIsLoopback ? '<p class="warn"><strong>That is an app on this computer.</strong> Continue only if you just started connecting from it.</p>' : ''}
  <p>It asks to <strong>read your open chats</strong> (${details.scope.map(escape).join(', ') || 'chats:read'}). It can't send, run or change anything, and code and secrets stay hidden.</p>
</div>
<ol>
  <li>On your Mac, open Abstract › Settings › Devices › Remote access and click <em>Connect an assistant</em>.</li>
  <li>Type the code it shows here. A code works once, for ten minutes.</li>
  <li>Your Mac then asks you to allow ${name}, and which projects it may read.</li>
</ol>
${error ? `<p class="error">${escape(error)}</p>` : ''}
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <p><label for="code" class="muted">Connection code</label><br>
  <input id="code" name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX" maxlength="9" required autofocus></p>
  <p><button name="decision" value="continue">Continue</button><button name="decision" value="deny" formnovalidate>Cancel</button></p>
</form>
<p class="muted">After you continue, this page waits up to two minutes while you answer on your Mac.</p>
</html>`;
}

export function messagePage(title: string, text: string, status = 400): Response {
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><title>${escape(title)}</title><style>${STYLE}</style>
<h1>${escape(title)}</h1><p>${escape(text)}</p></html>`, {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'", 'X-Frame-Options': 'DENY' },
  });
}

/** No framing, no scripts: the page can't be embedded or made to run anything. */
export function pageHeaders(headers: Headers): Headers {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Cache-Control', 'no-store');
  return headers;
}
