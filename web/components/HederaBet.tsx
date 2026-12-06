// The people's bet button on /hedera (D89): take $2 of the other side of one of our agents' offers, from the
// person's own Privy embedded wallet on Hedera testnet (chain 296). The server builds the unsigned steps (mint
// test dollars, approve once, take) and sends a new player 2 HBAR for gas once; the wallet signs and pays the rest.
// People's agents stay on Sepolia (D50). Odds are shown only in money.
import { useState } from 'react';
import { claimText, moneyLine, type OfferState } from '../../core/hedera';
import { formatUsd } from '../../core/money';
import type { Hex } from '../../core/types';
import { useWallet, type HederaSignStep } from '../live/wallet';
import { useSession } from '../lib/session';
import { announce } from './Announcer';

/** What a person puts in per click. */
export const PERSON_STAKE = 2_000_000;

type Phase = { k: 'ready' } | { k: 'gas' } | { k: 'signing'; n: number; total: number } | { k: 'done'; tx: Hex } | { k: 'failed'; error: string };

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = (await r.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!r.ok || !out) throw new Error(out?.error ?? `the server answered ${r.status}`);
  return out;
}

/** The taker's side of an offer, and the money for a $2 take (the contract rounds the win down). */
export function personTake(o: OfferState): { stake: number; win: number; youBack: string } | null {
  const back = o.want > 0 ? Math.floor((o.stake * o.left) / o.want) : 0;
  const stake = Math.min(PERSON_STAKE, o.left);
  const win = stake === o.left ? back : Math.floor((stake * back) / o.left);
  if (stake <= 0 || win <= 0) return null;
  return { stake, win, youBack: claimText({ ...o, kind: o.kind === 'above' ? 'below' : 'above' }) };
}

export function HederaBet({ o, now }: { o: OfferState; now: number }) {
  const { me } = useSession();
  const { api } = useWallet();
  const [phase, setPhase] = useState<Phase>({ k: 'ready' });
  const t = personTake(o);
  if (!t || o.expires <= now + 20 || (o.by !== 'quoter' && o.by !== 'aiAgent')) return null;
  const money = moneyLine(t.stake, t.win);

  if (me?.session !== 'privy') {
    if (me?.user) return null; // a test login has no wallet that can sign on Hedera
    return (
      <a className="link-button small" href="/signin?next=/hedera" data-action="hedera-sign-in-to-bet" aria-label={`Sign in to bet ${formatUsd(BigInt(t.stake))} that ${t.youBack}`}>
        Sign in to bet {formatUsd(BigInt(t.stake))} that {t.youBack}
      </a>
    );
  }

  const busy = phase.k === 'gas' || phase.k === 'signing';
  const bet = async () => {
    if (!api?.sendHedera) {
      announce('Your wallet is still loading. Try again in a moment.', 'error');
      return;
    }
    try {
      setPhase({ k: 'gas' });
      const player = await post<{ address: Hex; drip: { hbar: number; tx: string | null } | null }>('/api/hedera/player', {});
      if (player.drip) announce(`Sent you ${player.drip.hbar} HBAR for gas on Hedera, once.`, 'info');
      const built = await post<{ steps: HederaSignStep[]; gasPrice: string; money: string }>('/api/hedera/tx', { action: 'take', offer: o.offer, stake: t.stake / 1e6, from: player.address });
      const hashes = await api.sendHedera(built.steps, built.gasPrice, (n, total, label) => {
        setPhase({ k: 'signing', n, total });
        announce(`Step ${n} of ${total}: ${label}`, 'info');
      });
      const tx = hashes.at(-1)!;
      setPhase({ k: 'done', tx });
      announce(`Bet placed on Hedera: ${built.money} that ${t.youBack}. It shows under Bets within a minute.`);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      setPhase({ k: 'failed', error });
      announce(`Your Hedera bet did not go through: ${error}`, 'error');
    }
  };

  return (
    <div className="hd-person-bet" data-state={phase.k}>
      <button
        type="button"
        className="btn"
        data-tone="yes"
        data-action="hedera-bet"
        data-offer={o.offer}
        data-state={phase.k}
        aria-busy={busy}
        disabled={busy || phase.k === 'done'}
        aria-label={`Bet ${formatUsd(BigInt(t.stake))} that ${t.youBack}, to win ${formatUsd(BigInt(t.win))}`}
        onClick={() => void bet()}
      >
        {phase.k === 'gas'
          ? 'Getting gas ready…'
          : phase.k === 'signing'
            ? `Signing ${phase.n} of ${phase.total}…`
            : phase.k === 'done'
              ? 'Bet placed'
              : `Bet ${formatUsd(BigInt(t.stake))} that ${t.youBack}`}
      </button>
      <span className="muted small num">{money}</span>
      {phase.k === 'failed' ? <span className="hd-block small">{phase.error}</span> : null}
    </div>
  );
}
