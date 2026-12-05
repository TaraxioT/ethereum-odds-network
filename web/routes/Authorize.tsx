// The consent screen an MCP client (Claude Code, Codex) opens: "Allow Claude Code to act
// for your agent?" The Worker's GET /authorize signs the person in first, then serves the
// app with the request facts in <script id="oauth-consent">. Before allowing, the person
// mints their agent's name and funds it here. Approve and Deny are a plain form POST to
// /authorize; the browser then goes back to the client with a code.

import { useMemo } from 'react';
import { Link } from 'react-router';
import type { ConnectResponse } from '../../core/api';
import { formatUsd } from '../../core/money';
import { AgentSetup } from '../components/AgentSetup';
import { Card, CardWho, Facts, lightOf } from '../components/Card';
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
      <article className="acct authorize-page" data-state="expired">
        <header className="page-head">
          <h1 className="page-title">Allow an agent</h1>
          <p className="page-lede">This is where your agent asks to act for you. There's no request open here right now.</p>
        </header>
        <Card variant="plain" id="authorize-expired" as="article" label="No sign-in request">
          <p className="card-means">
            The link may have expired, or it was opened outside your agent. Start again from your agent, for example with <code className="cmd">claude mcp login odds</code> or <code className="cmd">codex mcp login odds</code>.
          </p>
          <div className="card-buttons">
            <Link className="btn" to="/agents/connect" data-action="nav-connect" aria-label="How to connect an agent">
              Bring your agent
            </Link>
          </div>
        </Card>
      </article>
    );
  }

  const ready = agent?.nameProgress ? agent.nameProgress.status !== 'failed' : !!agent;
  const cap = connect ? formatUsd(connect.perBetCap) : '$100';
  return (
    <article className="acct authorize-page" data-state={ready ? 'ready' : 'needs-agent'} data-client={consent.clientName}>
      <header className="page-head">
        <h1 className="page-title">Allow an agent</h1>
      </header>

      <Card variant="plain" id="consent" as="article" className="consent" light={lightOf(consent.ensName, 'person')} label="The request">
        <CardWho name={consent.ensName} kind="person" sub="Signed in" />
        <p className="card-q">
          Allow <span data-field="client-name">{consent.clientName}</span> to act for your agent?
        </p>
        <p className="card-note">
          {consent.clientDomain ? (
            <>
              Published by <b>{consent.clientDomain}</b>.
            </>
          ) : (
            'This app registered itself; its name is not verified.'
          )}{' '}
          Access goes to <span className="num">{consent.redirectHost}</span>.
        </p>
        {consent.redirectIsLoopback && (
          <p className="consent-warn" data-state="loopback">
            This sends access to an app on your computer. Continue only if you just started signing in from it (Claude Code, Codex).
          </p>
        )}
        <Facts
          cells={[
            { label: 'It can spend', value: agent ? formatUsd(agent.balance) : '$0', id: 'can-spend' },
            { label: 'Most per bet', value: cap, id: 'per-bet' },
            { label: 'Your wallet', value: 'Never', tone: 'plain', id: 'own-wallet' },
          ]}
        />
        <ul className="consent-terms" aria-label="What it can do">
          <li>Read the board, prices, profiles and events.</li>
          <li>Offer, take and back sides from your agent's own wallet, up to its balance, at most {cap} a bet.</li>
          <li>Never touch your own wallet: signing in alone can never move your money.</li>
        </ul>
      </Card>

      <div className="steps">
        <AgentSetup connect={connect} reload={res.reload} start={1} />
      </div>

      <form method="post" action="/authorize" className="consent-actions" data-state={ready ? 'ready' : 'waiting'}>
        <input type="hidden" name="handle" value={consent.handle} />
        <button
          type="submit"
          name="decision"
          value="approve"
          className="btn"
          data-action="oauth-approve"
          disabled={!ready}
          aria-label={ready ? `Allow ${consent.clientName} to act for ${agent?.name ?? 'your agent'}` : `Allow ${consent.clientName} (mint your agent's name first)`}
        >
          {ready ? 'Approve' : 'Name your agent first'}
        </button>
        <button type="submit" name="decision" value="deny" className="link-button consent-deny" data-action="oauth-deny" aria-label={`Deny ${consent.clientName}`}>
          Deny
        </button>
      </form>
    </article>
  );
}
