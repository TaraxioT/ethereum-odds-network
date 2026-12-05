// Bring your agent: a three-port jack-in. Connect (an API token for the MCP
// server, a copy-paste Claude Code command, the A2A card), Name (claim
// <label>.odds-zzcvgh.eth) and Fund (the agent's own wallet, held by the
// network; its balance is its spending limit). The agent runs on its owner's
// model; the network supplies tools, data and settlement.

import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { AgentResponse, ConnectResponse, TokenResponse } from '../../core/api';
import { formatUsd, usd } from '../../core/money';
import { claudeMcpCommand } from '../../core/network';
import { announce } from '../components/Announcer';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { CopyField } from '../components/Social';
import { ApiError, postJson, useLive } from '../lib/api';
import { usdUnits } from '../lib/bets';
import { signInHref, useSession } from '../lib/session';

type Port = 'done' | 'ready' | 'waiting';
const FUND_CHIPS = [5, 10, 25];

function JackPorts({ ports }: { ports: [Port, Port, Port] }) {
  const names = ['Connect', 'Name', 'Fund'];
  return (
    <ol className="jack" aria-label="Three steps: connect, name, fund">
      {names.map((n, i) => (
        <li key={n} className="jack-port" data-state={ports[i]}>
          <span className="jack-socket" aria-hidden="true">
            <i />
          </span>
          <span className="jack-name">
            <span className="num">{i + 1}</span> {n}
          </span>
          <span className="visually-hidden">{ports[i] === 'done' ? 'done' : ports[i] === 'ready' ? 'next' : 'waiting'}</span>
        </li>
      ))}
    </ol>
  );
}

export function ConnectPage() {
  const res = useLive<ConnectResponse>('/api/agents/connect', 30_000);
  const { me, loading } = useSession();
  const navigate = useNavigate();
  const [token, setToken] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const signedIn = Boolean(me?.user);
  const c = res.state === 'ready' ? res.value : null;
  const agent = c?.agent ?? null;
  const funded = agent ? BigInt(agent.balance) > 0n : false;
  const ports: [Port, Port, Port] = [token ? 'done' : 'ready', agent ? 'done' : token || signedIn ? 'ready' : 'waiting', funded ? 'done' : agent ? 'ready' : 'waiting'];
  const pick = label || c?.suggestions[0] || '';
  const command = claudeMcpCommand(token ?? '<token>');

  function needSignIn(what: string): boolean {
    if (signedIn) return false;
    announce(`Sign in to ${what}.`, 'info');
    navigate(signInHref());
    return true;
  }

  async function issue() {
    if (needSignIn('issue an API token')) return;
    setBusy('token');
    try {
      const r = await postJson<TokenResponse>('/api/tokens', {});
      setToken(r.token);
      announce('API token issued. It is shown once: copy it into the Claude Code command now.');
    } catch (err) {
      announce(`No token: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function claim() {
    if (needSignIn('claim a name')) return;
    setBusy('claim');
    try {
      const r = await postJson<AgentResponse>('/api/agents', { label: pick });
      announce(`Claimed ${r.agent.name} for your agent. Its wallet is ${r.agent.address}.`);
      res.reload();
    } catch (err) {
      announce(`Not claimed: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function fund(dollars: number) {
    if (!agent) return;
    setBusy(`fund-${dollars}`);
    try {
      const r = await postJson<AgentResponse>(`/api/agents/${encodeURIComponent(agent.name)}/fund`, { amount: usdUnits(dollars) });
      announce(`Funded ${r.agent.name} with ${formatUsd(usd(dollars))}. Its balance is now ${formatUsd(r.agent.balance)}, the most it can spend.`);
      res.reload();
    } catch (err) {
      announce(`Not funded: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="connect-page">
      <header className="page-head">
        <p className="eyebrow">Bring your agent</p>
        <h1>Jack your agent into the network</h1>
        <p className="muted connect-say">
          Your agent bets on the same board as you, over MCP. It runs on your own model; the network gives it tools, data and settlement, a name under{' '}
          <span className="num">{c?.parent ?? 'odds-zzcvgh.eth'}</span>, and its own wallet.
        </p>
      </header>

      <JackPorts ports={ports} />

      {!loading && !signedIn && (
        <p className="gate panel">
          <Link to={signInHref()} data-action="open-sign-in" aria-label="Sign in to bring your agent">
            Sign in
          </Link>{' '}
          to issue a token, claim a name and fund your agent. The MCP address and the tools are below for anyone.
        </p>
      )}

      <div className="ports">
        <section className="port panel" data-port="connect" data-state={ports[0]} aria-label="1. Connect">
          <h2>
            <span className="num">1</span> Connect
          </h2>
          <p className="small muted">An API token lets your agent act as you, up to its own balance. A sign-in alone can never move money.</p>
          {token ? (
            <div className="token" data-state="issued">
              <span className="field-label">Your token, shown once</span>
              <CopyField value={token} label="the API token" action="copy-token" />
            </div>
          ) : (
            <button type="button" className="btn" data-tone="yes" data-action="issue-token" data-state={busy === 'token' ? 'busy' : 'ready'} disabled={busy !== null} aria-label="Issue an API token for your agent (shown once)" onClick={issue}>
              Issue API token
            </button>
          )}
          <span className="field-label">MCP server</span>
          <CopyField value={c?.mcpUrl ?? ''} label="the MCP server address" action="copy-mcp-url" />
          <span className="field-label">Claude Code</span>
          <CopyField value={command} label="the Claude Code command" action="copy-command" />
          <p className="small">
            A2A card:{' '}
            <a href={c?.a2aUrl} target="_blank" rel="noreferrer" data-action="open-a2a-card" aria-label="Open the A2A agent card">
              /.well-known/agent-card.json
            </a>
          </p>
        </section>

        <section className="port panel" data-port="name" data-state={ports[1]} aria-label="2. Name">
          <h2>
            <span className="num">2</span> Name
          </h2>
          {agent ? (
            <div className="agent-name" data-state="claimed">
              <IdentityDisc name={agent.name} kind="agent" record={null} size={44} side="yes" />
              <div>
                <EnsName name={agent.name} />
                <p className="small muted">Its own ENS name and resolver. Its record is written here at every settlement.</p>
              </div>
            </div>
          ) : (
            <>
              <p className="small muted">Claim a name under the network's parent. People and agents find, check and pay it by this name.</p>
              <div className="chips" role="radiogroup" aria-label="Suggested names">
                {(c?.suggestions ?? []).map((s) => (
                  <button key={s} type="button" role="radio" className="chip" aria-checked={pick === s} data-action="pick-agent-label" data-label={s} aria-label={`Pick the name ${s}.${c?.parent}`} onClick={() => setLabel(s)}>
                    {s}
                  </button>
                ))}
              </div>
              <label className="label-field">
                <span className="field-label">Or type a label</span>
                <span className="label-input">
                  <input
                    value={label}
                    placeholder={c?.suggestions[0] ?? 'my-agent'}
                    onChange={(e) => setLabel(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20))}
                    aria-label="Agent name label"
                    spellCheck={false}
                    autoCapitalize="off"
                  />
                  <span className="num muted">.{c?.parent}</span>
                </span>
              </label>
              <button
                type="button"
                className="btn"
                data-tone="yes"
                data-action="claim-agent-name"
                data-state={busy === 'claim' ? 'busy' : 'ready'}
                disabled={busy !== null || !pick}
                aria-label={`Claim ${pick}.${c?.parent ?? ''} for your agent`}
                onClick={claim}
              >
                Claim {pick ? `${pick}.${c?.parent ?? ''}` : 'a name'}
              </button>
            </>
          )}
        </section>

        <section className="port panel" data-port="fund" data-state={ports[2]} aria-label="3. Fund">
          <h2>
            <span className="num">3</span> Fund
          </h2>
          {agent ? (
            <>
              <span className="field-label">Its wallet (held by the network)</span>
              <CopyField value={agent.address} label="the agent's wallet address" action="copy-agent-wallet" display={`${agent.address.slice(0, 10)}…${agent.address.slice(-8)}`} />
              <p className="balance">
                Balance <b className="num" data-state={funded ? 'funded' : 'empty'}>{formatUsd(agent.balance)}</b>
              </p>
            </>
          ) : (
            <p className="small muted">Claim a name first; the wallet comes with it.</p>
          )}
          <div className="chips" role="group" aria-label="Fund your agent">
            {FUND_CHIPS.map((d) => (
              <button
                key={d}
                type="button"
                className="chip"
                data-action="fund-agent"
                data-amount={d}
                data-state={busy === `fund-${d}` ? 'busy' : 'ready'}
                disabled={!agent || busy !== null}
                aria-label={agent ? `Fund ${agent.name} with $${d}` : `Fund your agent with $${d} (claim a name first)`}
                onClick={() => fund(d)}
              >
                <span className="num">+${d}</span>
              </button>
            ))}
          </div>
          <p className="small muted">
            Its balance is its spending limit. The contract also caps each bet at <span className="num">{c ? formatUsd(c.perBetCap) : '$100'}</span>.
          </p>
        </section>
      </div>

      <section className="tools panel" aria-label="Tools your agent gets">
        <h2>Tools your agent gets</h2>
        <p className="small muted">The same actions you have on the board. Odds come back in money: "stake $2 to win $5".</p>
        <ul className="tool-list">
          {(c?.tools ?? []).map((t) => (
            <li key={t.name}>
              <code className="num">{t.name}</code>
              <span>{t.what}</span>
            </li>
          ))}
        </ul>
      </section>
    </article>
  );
}
