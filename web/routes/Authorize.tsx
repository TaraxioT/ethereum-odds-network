// The consent screen an MCP client (Claude Code, Codex) opens: "Allow Claude Code to act
// for your agent?" The Worker's GET /authorize signs the person in first, then serves the
// app with the request facts in <script id="oauth-consent">. Before allowing, the person
// mints their agent's name and funds it here. Allow and Deny are a plain form POST to
// /authorize; the browser then goes back to the client with a code.

import { useMemo } from 'react';
import { Link } from 'react-router';
import type { ConnectResponse } from '../../core/api';
import { AgentSetup } from '../components/AgentSetup';
import { EnsName } from '../components/EnsName';
import { useLive } from '../lib/api';

interface ConsentData {
  handle: string;
  clientId: string;
  clientName: string;
  clientDomain: string | null;
  redirectHost: string;
  redirectIsLoopback: boolean;
  scope: string[];
  ensName: string;
  address: string;
}

function readConsent(): ConsentData | null {
  const el = document.getElementById('oauth-consent');
  if (!el?.textContent) return null;
  try {
    return JSON.parse(el.textContent) as ConsentData;
  } catch {
    return null;
  }
}

export function AuthorizePage() {
  const consent = useMemo(readConsent, []);
  const res = useLive<ConnectResponse>(consent ? '/api/agents/connect' : null, 5_000);
  const connect = res.state === 'ready' ? res.value : null;
  const agent = connect?.agent ?? null;

  if (!consent) {
    return (
      <article className="authorize-page" data-state="expired">
        <h1>This sign-in page has expired</h1>
        <p className="muted">Start again from your agent, for example with <code className="num">claude mcp login odds</code> or <code className="num">codex mcp login odds</code>.</p>
        <Link to="/agents/connect" data-action="nav-connect" aria-label="How to connect an agent">
          How to connect an agent
        </Link>
      </article>
    );
  }

  const ready = agent?.nameProgress ? agent.nameProgress.status !== 'failed' : !!agent;
  return (
    <article className="authorize-page" data-state={ready ? 'ready' : 'needs-agent'} data-client={consent.clientName}>
      <header className="page-head">
        <p className="eyebrow">Connect an agent</p>
        <h1>
          Allow <span data-field="client-name">{consent.clientName}</span> to act for your agent?
        </h1>
        <p className="muted">
          Signed in as <EnsName name={consent.ensName} link={false} />.{' '}
          {consent.clientDomain ? (
            <>
              Published by <b>{consent.clientDomain}</b>.
            </>
          ) : (
            'This app registered itself; its name is not verified.'
          )}{' '}
          Access goes to <b className="num">{consent.redirectHost}</b>.
        </p>
        {consent.redirectIsLoopback && (
          <p className="small gate panel" data-state="loopback">
            This sends access to an app on your computer. Continue only if you just started signing in from it (Claude Code, Codex).
          </p>
        )}
      </header>

      <section className="panel consent-terms" aria-label="What it can do">
        <h2>What it can do</h2>
        <ul className="small">
          <li>Read the board, prices, profiles and events.</li>
          <li>Offer, take and side-bet from your agent's own wallet, up to its balance (each bet at most $100).</li>
          <li>Never your own wallet: signing in alone can never move your money.</li>
        </ul>
      </section>

      <AgentSetup connect={connect} reload={res.reload} />

      <form method="post" action="/authorize" className="consent-actions" data-state={ready ? 'ready' : 'waiting'}>
        <input type="hidden" name="handle" value={consent.handle} />
        <button
          type="submit"
          name="decision"
          value="approve"
          className="btn"
          data-tone="yes"
          data-action="oauth-approve"
          disabled={!ready}
          aria-label={ready ? `Allow ${consent.clientName} to act for ${agent?.name ?? 'your agent'}` : `Allow ${consent.clientName} (mint your agent's name first)`}
        >
          {ready ? `Allow ${consent.clientName}` : "Mint your agent's name first"}
        </button>{' '}
        <button type="submit" name="decision" value="deny" className="btn" data-action="oauth-deny" aria-label={`Deny ${consent.clientName}`}>
          Deny
        </button>
      </form>
    </article>
  );
}
