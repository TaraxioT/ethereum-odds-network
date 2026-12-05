// Your agent's name and wallet, on the consent screen and on /agents/connect,
// as two numbered step cards.
// Name: mint agent.<you>, e.g. agent.maya.oddsdesk.eth: one agent per person, no
//   name to choose (the network sends every transaction).
// Fund: USDC from your own wallet to the agent's; its balance is its spending limit.
//   test sessions: the Worker sends it from the test key
//   Privy sessions: the embedded wallet sends one USDC transfer (no pop-up when the wallet layer sponsors gas)

import { useState, type ReactNode } from 'react';
import { encodeFunctionData } from 'viem';
import type { AgentResponse, ConnectResponse } from '../../core/api';
import { erc20Abi } from '../../core/abi';
import { formatUsd, usd } from '../../core/money';
import type { Hex } from '../../core/types';
import { ApiError, postJson } from '../lib/api';
import { usdUnits } from '../lib/bets';
import { useSession } from '../lib/session';
import { useWallet } from '../live/wallet';
import { announce } from './Announcer';
import { Card, lightOf, Stamp } from './Card';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';
import { NameProgressView } from './Names';

const FUND_CHIPS = [5, 10, 25];

/** A numbered step card: "2  NAME YOUR AGENT  [DONE]". */
export function StepCard({ n, title, port, state, light, children }: { n: number; title: string; port: string; state: 'done' | 'ready' | 'waiting'; light?: string | null; children: ReactNode }) {
  return (
    <Card variant="plain" as="article" id={`step-${port}`} className="step" state={state} light={state === 'done' ? (light ?? 'var(--cta)') : null} data={{ port }} label={title}>
      <header className="step-head">
        <span className="step-n num" aria-hidden="true">
          {n}
        </span>
        <h2 className="section-head step-title">{title}</h2>
        {state === 'done' && <Stamp tone="win">Done</Stamp>}
      </header>
      {children}
    </Card>
  );
}

export function AgentSetup({ connect, reload, start = 2 }: { connect: ConnectResponse | null; reload: () => void; start?: number }) {
  const { me } = useSession();
  const { api, config } = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const agent = connect?.agent ?? null;
  const funded = agent ? BigInt(agent.balance) > 0n : false;
  /** The one name this person's agent gets: agent.<their name>. */
  const toMint = me?.user?.ensName ? `agent.${me.user.ensName}` : null;
  const progress = agent?.nameProgress ?? null;
  const cap = connect ? formatUsd(connect.perBetCap) : '$100';

  async function mint() {
    setBusy('mint');
    try {
      // No label: the name is always agent.<your name>.
      const r = await postJson<AgentResponse>('/api/agents', {});
      announce(`Minting ${r.agent.name} for your agent. Its wallet is ${r.agent.address}.`);
      reload();
    } catch (err) {
      announce(`Not minted: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  async function fund(dollars: number) {
    if (!agent) return;
    setBusy(`fund-${dollars}`);
    try {
      if (me?.session === 'privy' && config?.data === 'live') {
        if (!api) throw new Error('your wallet is not ready yet');
        const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [agent.address as Hex, BigInt(usdUnits(dollars))] });
        announce(`Sending ${formatUsd(usd(dollars))} to ${agent.name}…`, 'info');
        await api.sendSteps(config.chainId, [{ kind: 'transfer', to: config.contracts.usdc, data, label: `Fund ${agent.name}` }]);
        announce(`Funded ${agent.name} with ${formatUsd(usd(dollars))}.`);
      } else {
        const r = await postJson<AgentResponse>(`/api/agents/${encodeURIComponent(agent.name)}/fund`, { amount: usdUnits(dollars) });
        announce(`Funded ${r.agent.name} with ${formatUsd(usd(dollars))}. Its balance is now ${formatUsd(r.agent.balance)}, the most it can spend.`);
      }
      reload();
    } catch (err) {
      announce(`Not funded: ${err instanceof ApiError ? err.message : err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(null);
    }
  }

  const light = agent ? lightOf(agent.name, 'agent') : null;
  return (
    <div className="agent-setup" data-state={!agent ? 'unnamed' : funded ? 'funded' : 'named'}>
      <StepCard n={start} title="Name your agent" port="name" state={agent ? 'done' : 'ready'} light={light}>
        {agent ? (
          <div className="agent-name" data-state={progress?.status ?? 'claimed'}>
            <IdentityDisc name={agent.name} kind="agent" record={null} size={44} state={progress && progress.status !== 'ready' ? 'thinking' : null} />
            <div className="agent-name-text">
              {progress ? <NameProgressView name={progress} what={`Minting ${agent.name}`} /> : <EnsName name={agent.name} kind="agent" />}
              <p className="card-note">It gets its own records (what it does, where to reach it, how to pay it) and its own odds record. The network keeps the name; your agent edits its own records.</p>
            </div>
          </div>
        ) : (
          <div className="agent-mint" data-state={busy === 'mint' ? 'busy' : toMint ? 'ready' : 'signed-out'}>
            {toMint ? (
              <p className="agent-mint-name">
                <span className="field-label">Its name</span>
                <EnsName name={toMint} kind="agent" link={false} />
              </p>
            ) : (
              <p className="card-note">Sign in first: your agent's name is agent. followed by yours.</p>
            )}
            <button
              type="button"
              className="btn"
              data-action="mint-agent-name"
              data-state={busy === 'mint' ? 'busy' : toMint ? 'available' : 'empty'}
              disabled={busy !== null || !toMint}
              aria-label={toMint ? `Mint ${toMint} for your agent` : 'Mint a name for your agent'}
              onClick={() => void mint()}
            >
              {busy === 'mint' ? 'Minting' : 'Mint its name'}
            </button>
            <p className="card-note">One agent per person, named after you. The network sends the transactions on Sepolia: no wallet pop-ups, nothing to pay.</p>
          </div>
        )}
      </StepCard>

      <StepCard n={start + 1} title="Fund it" port="fund" state={funded ? 'done' : agent ? 'ready' : 'waiting'} light={light}>
        {agent ? (
          <p className="balance">
            <span className="balance-who">
              Wallet <span className="num">{`${agent.address.slice(0, 6)}…${agent.address.slice(-4)}`}</span> holds
            </span>
            <b className="num money" data-state={funded ? 'funded' : 'empty'} data-balance={agent.balance}>
              {formatUsd(agent.balance)}
            </b>
          </p>
        ) : (
          <p className="card-note">Mint its name first; the wallet comes with it.</p>
        )}
        <div className="fund-row" role="group" aria-label="Fund your agent">
          {FUND_CHIPS.map((d) => (
            <button
              key={d}
              type="button"
              className="btn"
              data-tone={funded ? 'quiet' : undefined}
              data-action="fund-agent"
              data-amount={d}
              data-state={busy === `fund-${d}` ? 'busy' : 'ready'}
              disabled={!agent || busy !== null}
              aria-label={agent ? `Fund ${agent.name} with $${d} from your wallet` : `Fund your agent with $${d} (mint its name first)`}
              onClick={() => fund(d)}
            >
              <span className="num">+${d}</span>
            </button>
          ))}
        </div>
        <p className="card-means">
          From your wallet to the agent's. Its balance is the most it can spend, and each bet is capped at <b className="num">{cap}</b>. It can never touch your own wallet.
        </p>
      </StepCard>
    </div>
  );
}
