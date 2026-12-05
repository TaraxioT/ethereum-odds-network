// Bring your agent: a three-port jack-in. Connect (one command for Claude Code or
// Codex; the first use opens this site to sign in, mint the agent's name and allow
// it, like adding any OAuth app; or an API token for scripts), Name (mint
// <label>.agent.odds-zzcvgh.eth) and Fund (the agent's own wallet; its balance is
// its spending limit). The agent runs on its owner's model; the network supplies
// tools, data and settlement.

import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { ConnectResponse, TokenResponse } from '../../core/api';
import { claudeMcpCommand, codexMcpCommands, oauthClaudeCommand } from '../../core/network';
import { AgentSetup } from '../components/AgentSetup';
import { announce } from '../components/Announcer';
import { JackPorts, type Port } from '../components/JackPorts';
import { CopyField } from '../components/Social';
import { ApiError, postJson, useLive } from '../lib/api';
import { signInHref, useSession } from '../lib/session';

export function ConnectPage() {
  const res = useLive<ConnectResponse>('/api/agents/connect', 15_000);
  const { me, loading } = useSession();
  const navigate = useNavigate();
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const signedIn = Boolean(me?.user);
  const c = res.state === 'ready' ? res.value : null;
  const agent = c?.agent ?? null;
  const funded = agent ? BigInt(agent.balance) > 0n : false;
  const ports: [Port, Port, Port] = [token ? 'done' : 'ready', agent ? 'done' : token || signedIn ? 'ready' : 'waiting', funded ? 'done' : agent ? 'ready' : 'waiting'];
  const mcpUrl = c?.mcpUrl;
  const claude = c?.commands?.claude ?? oauthClaudeCommand(mcpUrl);
  const codex = c?.commands?.codex ?? codexMcpCommands(mcpUrl);

  async function issue() {
    if (!signedIn) {
      announce('Sign in to issue an API token.', 'info');
      navigate(signInHref());
      return;
    }
    setBusy(true);
    try {
      const r = await postJson<TokenResponse>('/api/tokens', {});
      setToken(r.token);
      announce('API token issued. It is shown once: copy it into the Claude Code command now.');
    } catch (err) {
      announce(`No token: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="connect-page">
      <header className="page-head">
        <p className="eyebrow">Bring your agent</p>
        <h1>Jack your agent into the network</h1>
        <p className="muted connect-say">
          Your agent bets on the same board as you, over MCP. It runs on your own model; the network gives it tools, data and settlement, a name under{' '}
          <span className="num">{c?.agentParent ?? c?.parent ?? 'agent.odds-zzcvgh.eth'}</span>, and its own wallet.
        </p>
      </header>

      <JackPorts ports={ports} />

      {!loading && !signedIn && (
        <p className="gate panel">
          <Link to={signInHref()} data-action="open-sign-in" aria-label="Sign in to bring your agent">
            Sign in
          </Link>{' '}
          to name and fund your agent. Or just run the command below: your agent opens this site to sign you in.
        </p>
      )}

      <div className="ports">
        <section className="port panel" data-port="connect" data-state={ports[0]} aria-label="Connect">
          <h2>
            <span className="num">→</span> Connect
          </h2>
          <p className="small muted">One command. The first time your agent uses the network it opens this site: sign in, name your agent, allow it. Signing in alone can never move your money.</p>
          <span className="field-label">Claude Code</span>
          <CopyField value={claude} label="the Claude Code command" action="copy-claude-command" />
          <span className="field-label">Codex</span>
          {codex.map((cmd, i) => (
            <CopyField key={cmd} value={cmd} label={`Codex command ${i + 1}`} action={`copy-codex-command-${i + 1}`} />
          ))}
          <span className="field-label">MCP server</span>
          <CopyField value={c?.mcpUrl ?? ''} label="the MCP server address" action="copy-mcp-url" />
          <details className="token-alt" open={!!token}>
            <summary className="small">Or an API token (scripts, clients without browser sign-in)</summary>
            {token ? (
              <div className="token" data-state="issued">
                <span className="field-label">Your token, shown once</span>
                <CopyField value={token} label="the API token" action="copy-token" />
                <span className="field-label">Claude Code with the token</span>
                <CopyField value={claudeMcpCommand(token, c?.mcpUrl)} label="the Claude Code command" action="copy-command" />
              </div>
            ) : (
              <button type="button" className="btn" data-action="issue-token" data-state={busy ? 'busy' : 'ready'} disabled={busy} aria-label="Issue an API token for your agent (shown once)" onClick={issue}>
                Issue API token
              </button>
            )}
          </details>
          <p className="small">
            A2A card:{' '}
            <a href={c?.a2aUrl} target="_blank" rel="noreferrer" data-action="open-a2a-card" aria-label="Open the A2A agent card">
              /.well-known/agent-card.json
            </a>
          </p>
        </section>

        {signedIn ? (
          <AgentSetup connect={c} reload={res.reload} />
        ) : (
          <section className="port panel" data-port="name" data-state="waiting" aria-label="Name and fund">
            <h2>Name and fund</h2>
            <p className="small muted">Sign in first: your agent gets its own ENS name and wallet, funded by you.</p>
          </section>
        )}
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
