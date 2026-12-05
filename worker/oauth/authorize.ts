// /authorize: the page an MCP client (Claude Code, Codex, ...) opens in the browser.
//
//   GET  /authorize?client_id=...&code_challenge=...   not signed in (or no name yet) -> /signin?next=<this URL>
//                                                      signed in -> the consent screen: the web app's shell with the
//                                                      request facts in <script id="oauth-consent"> (the React route
//                                                      /authorize renders it, with the agent-name mint and funding)
//   POST /authorize  handle, decision=approve|deny     approve -> completeAuthorization -> 302 to the client with a code
//
// The authorization request itself stays server-side between the two (the provider's consent
// helpers): the form carries only a one-time handle bound to this browser by a __Host- cookie.
// What the grant can do is fixed here, from the person's own session: props = { owner, ownerName },
// and the MCP tools act only through that person's agent wallet.

import { AuthorizationError, CimdFetchError } from '@cloudflare/workers-oauth-provider';
import { readSession } from '../auth/cookie';
import { partyOf } from '../session';
import type { TokenOwner } from '../tokens/store';
import { OAUTH_SCOPE, type OAuthEnv } from './provider';

/** What the consent screen shows. Every client-supplied string is escaped by React (or below). */
export interface ConsentData {
  handle: string;
  clientId: string;
  clientName: string;
  /** For a Client ID Metadata Document client: the domain that published it. */
  clientDomain: string | null;
  /** Where the code goes. */
  redirectHost: string;
  /** The code goes to an app on this computer (Claude Code, Codex): warn. */
  redirectIsLoopback: boolean;
  scope: string[];
  /** The signed-in person. */
  ensName: string;
  address: string;
}

const escape = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(status: number, title: string, body: string, headers = new Headers()): Response {
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'no-store');
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>` +
      `<body style="font:16px/1.5 system-ui,sans-serif;background:#0a1220;color:#dbe7f5;max-width:36rem;margin:3rem auto;padding:0 16px">${body}</body>`,
    { status, headers },
  );
}

function oauthFailure(err: unknown): Response {
  if (err instanceof AuthorizationError && err.redirectTo) return Response.redirect(err.redirectTo, 302);
  if (err instanceof AuthorizationError) return page(400, 'Sign-in stopped', `<h1>Sign-in stopped</h1><p>${escape(err.description)}</p><p>Start again from your agent (for example <code>claude mcp login odds</code>).</p>`);
  if (err instanceof CimdFetchError) return page(400, 'App not verified', '<h1>This app could not be verified</h1><p>Its metadata document could not be fetched. Try again in a moment.</p>');
  throw err;
}

/** The web app's shell with the consent facts embedded, or a plain form when the shell isn't there. */
async function consentShell(request: Request, env: Env, data: ConsentData, headers: Headers): Promise<Response> {
  let html = '';
  try {
    const assets = (env as Env & { ASSETS?: Fetcher }).ASSETS;
    const res = assets ? await assets.fetch(new URL('/', request.url)) : null;
    if (res?.ok) html = await res.text();
  } catch {
    html = '';
  }
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'no-store');
  const blob = `<script type="application/json" id="oauth-consent">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
  if (html.includes('</head>')) return new Response(html.replace('</head>', `${blob}</head>`), { headers });
  // No built web app (tests, a bare Worker): the same choice as a plain form.
  return page(
    200,
    `Allow ${data.clientName}?`,
    `${blob}<h1>Allow ${escape(data.clientName)} to act for your agent?</h1>` +
      `<p>Signed in as <b>${escape(data.ensName)}</b>. The code goes to <b>${escape(data.redirectHost)}</b>.</p>` +
      `<form method="post" action="/authorize"><input type="hidden" name="handle" value="${escape(data.handle)}">` +
      `<button name="decision" value="approve" data-action="oauth-approve" aria-label="Allow ${escape(data.clientName)} to act for your agent">Allow</button> ` +
      `<button name="decision" value="deny" data-action="oauth-deny" aria-label="Deny ${escape(data.clientName)}">Deny</button></form>`,
    headers,
  );
}

/** The signed-in person (with a name), or null. */
function signedIn(request: Request, env: Env) {
  const session = readSession(request, env);
  return session ? partyOf(session, env) : null;
}

/** GET /authorize */
export async function authorizeGet(request: Request, env: Env): Promise<Response> {
  const oauth = (env as OAuthEnv).OAUTH_PROVIDER;
  if (!oauth) return page(404, 'Not here', '<h1>Sign-in for agents needs https</h1>');
  let authRequest;
  try {
    authRequest = await oauth.parseAuthRequest(request);
  } catch (err) {
    return oauthFailure(err);
  }
  const user = signedIn(request, env);
  if (!user) {
    const url = new URL(request.url);
    return new Response(null, { status: 302, headers: { location: `/signin?next=${encodeURIComponent(url.pathname + url.search)}`, 'cache-control': 'no-store' } });
  }
  try {
    const details = await oauth.describeConsent(authRequest);
    const consent = await oauth.beginConsent(authRequest);
    const data: ConsentData = {
      handle: consent.handle,
      clientId: details.clientId,
      clientName: details.clientName,
      clientDomain: details.clientDomain ?? null,
      redirectHost: details.redirectHost,
      redirectIsLoopback: details.redirectIsLoopback,
      scope: details.scope.length ? details.scope : [OAUTH_SCOPE],
      ensName: user.ensName,
      address: user.address,
    };
    return consentShell(request, env, data, consent.headers);
  } catch (err) {
    return oauthFailure(err);
  }
}

/** POST /authorize (form: handle, decision) */
export async function authorizePost(request: Request, env: Env): Promise<Response> {
  const oauth = (env as OAuthEnv).OAUTH_PROVIDER;
  if (!oauth) return page(404, 'Not here', '<h1>Sign-in for agents needs https</h1>');
  const user = signedIn(request, env);
  if (!user) return page(401, 'Signed out', '<h1>You are signed out</h1><p>Start again from your agent.</p>');
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return page(400, 'Bad request', '<h1>Expected a form</h1>');
  }
  const handle = String(form.get('handle') ?? '');
  try {
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const approved = await oauth.approveConsent(request, handle, { scope: [OAUTH_SCOPE] });
    const props: TokenOwner = { tokenId: `oauth:${approved.request.clientId}`.slice(0, 120), owner: user.address.toLowerCase(), ownerName: user.ensName };
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: user.address.toLowerCase(),
      metadata: { ownerName: user.ensName },
      scope: [OAUTH_SCOPE],
      props,
    });
    approved.headers.set('location', redirectTo);
    approved.headers.set('cache-control', 'no-store');
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (err) {
    return oauthFailure(err);
  }
}
