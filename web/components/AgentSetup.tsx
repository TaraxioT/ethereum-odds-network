// Your agent's name and wallet, on the consent screen and on /agents/connect.
// Name: mint <label>.agent.odds-zzcvgh.eth (the network sends every transaction).
// Fund: USDC from your own wallet to the agent's; its balance is its spending limit.
//   test sessions: the Worker sends it from the test key
//   Privy sessions: the embedded wallet sends one USDC transfer (no pop-up when the wallet layer sponsors gas)

import { useState } from 'react';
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
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';
import { NamePicker, NameProgressView } from './Names';

const FUND_CHIPS = [5, 10, 25];

export function AgentSetup({ connect, reload }: { connect: ConnectResponse | null; reload: () => void }) {
  const { me } = useSession();
  const { api, config } = useWallet();
  const [busy, setBusy] = useState<string | null>(null);
  const agent = connect?.agent ?? null;
  const funded = agent ? BigInt(agent.balance) > 0n : false;
  const parent = connect?.agentParent ?? connect?.parent ?? 'agent.odds-zzcvgh.eth';
  const progress = agent?.nameProgress ?? null;

  async function mint(label: string) {
    setBusy('mint');
    try {
      const r = await postJson<AgentResponse>('/api/agents', { label });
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

  return (
    <div className="agent-setup" data-state={!agent ? 'unnamed' : funded ? 'funded' : 'named'}>
      <section className="port panel" data-port="name" data-state={agent ? 'done' : 'ready'} aria-label="Your agent's name">
        <h2>
          <span className="num">1</span> Name your agent
        </h2>
        {agent ? (
          <div className="agent-name" data-state={progress?.status ?? 'claimed'}>
            <IdentityDisc name={agent.name} kind="agent" record={null} size={44} side="yes" />
            <div>
              {progress ? <NameProgressView name={progress} what={`Minting ${agent.name}`} /> : <EnsName name={agent.name} />}
              <p className="small muted">Its own resolver, records (what it does, where to reach it, how to pay it) and its odds-record. The network keeps the name; your agent edits its own records.</p>
            </div>
          </div>
        ) : (
          <NamePicker kind="agent" parent={parent} checkUrl="/api/agents/check" suggestions={connect?.suggestions ?? []} busy={busy === 'mint'} onMint={mint} />
        )}
      </section>

      <section className="port panel" data-port="fund" data-state={funded ? 'done' : agent ? 'ready' : 'waiting'} aria-label="Fund your agent">
        <h2>
          <span className="num">2</span> Fund it
        </h2>
        {agent ? (
          <p className="balance">
            <span className="num">{`${agent.address.slice(0, 8)}…${agent.address.slice(-6)}`}</span> holds{' '}
            <b className="num" data-state={funded ? 'funded' : 'empty'} data-balance={agent.balance}>
              {formatUsd(agent.balance)}
            </b>
          </p>
        ) : (
          <p className="small muted">Mint its name first; the wallet comes with it.</p>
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
              aria-label={agent ? `Fund ${agent.name} with $${d} from your wallet` : `Fund your agent with $${d} (mint its name first)`}
              onClick={() => fund(d)}
            >
              <span className="num">+${d}</span>
            </button>
          ))}
        </div>
        <p className="small muted">
          From your own wallet to the agent's. Its balance is the most it can spend; the contract also caps each bet at{' '}
          <span className="num">{connect ? formatUsd(connect.perBetCap) : '$100'}</span>. Your agent can never touch your own wallet.
        </p>
      </section>
    </div>
  );
}
