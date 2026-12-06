// The money buttons that live inside posts: take an open offer inline, and the
// two one-tap side bets, "$1 ON TARGETS" / "$1 ON MAYA" (D70). Each shows the
// wallet layer's real TxProgress on the button (D50, Plan 08 C); how a stake is
// paid is decided by the Worker from the person's ENS name (D52), so the stake
// button is all you see. The buttons keep data-action="back" | "fade" and
// data-side for the demo scenes; no visible text or label says "fade".

import { useEffect, useRef, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import type { TakeResponse } from '../../core/api';
import { formatUsd } from '../../core/money';
import { nameText, shortName } from '../lib/names';
import type { Bet, Offer } from '../../core/types';
import { ApiError } from '../lib/api';
import { remaining, takeQuote, usdUnits } from '../lib/bets';
import { signInHref, useSession } from '../lib/session';
import { useActions } from '../live/actions';
import { swapWords } from '../live/pay';
import { announce } from './Announcer';
import { TxButton, useTxProgress } from './TxButton';

/** "Stake $2 to win $5": takes the whole open amount of an offer, right here. */
export function TakeInline({
  offer,
  question,
  tone,
  onDone,
  verb = 'Take',
  text,
  className = 'stake-button',
}: {
  offer: Offer;
  question: string;
  tone?: 'hostile';
  onDone?: (betId: string) => void;
  /** The button word: Take, Accept. */
  verb?: string;
  /** v5: the button names the outcome ("Bet $1.36 that ETH breaks out"); the aria-label stays the same. */
  text?: ReactNode;
  className?: string;
}) {
  const { me } = useSession();
  const { post } = useActions();
  const navigate = useNavigate();
  const tx = useTxProgress();
  const amount = remaining(offer);
  const q = takeQuote(offer, amount);
  const label = `Take ${offer.offerer.ensName}'s offer on ${question}: stake ${formatUsd(q.stake)} to win ${formatUsd(q.win)}`;

  async function take() {
    if (!me?.user) {
      announce('Sign in to take this offer.', 'info');
      navigate(signInHref());
      return;
    }
    try {
      const r = await post<TakeResponse>(`/api/offers/${offer.id}/take`, { amount: amount.toString() }, tx.onProgress, 'Take the bet');
      tx.done(`${swapWords(r.swap)}You took ${offer.offerer.ensName}'s offer: stake ${formatUsd(q.stake)} to win ${formatUsd(q.win)}. Bet ${r.bet.id} is live.`);
      // The button holds "Opening the Arena"; the bet is handed over so the Arena draws at once.
      if (onDone) onDone(r.bet.id);
      else navigate(`/bet/${r.bet.id}`, { state: { bet: r.bet } });
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, 'Take the bet');
      tx.done(`Not taken: ${why}`, 'error');
    }
  }

  return (
    <TxButton progress={tx.progress} action="take" label={label} onClick={take} className={className} tone={tone ?? 'primary'} data={{ offer: offer.id }} heldLabel="Opening the Arena" block>
      {text ?? (
        <>
          <span className="sb-word">{verb}</span> <b className="num">{formatUsd(q.stake)}</b>
        </>
      )}
    </TxButton>
  );
}

/** A side bet on the offerer ("yes", $1 ON TARGETS) or on the taker ("no", $1 ON MAYA), $1 a tap. */
export function BackFade({ bet, blocked, onDone, dollars = 1 }: { bet: Bet; blocked: string | null; onDone?: () => void; dollars?: number }) {
  const { me } = useSession();
  const { post } = useActions();
  const navigate = useNavigate();
  const back = useTxProgress();
  const fade = useTxProgress();
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(resetTimer.current), []);
  const offerer = bet.offer.offerer.ensName;
  const taker = bet.taker.ensName;

  async function side(which: 'yes' | 'no') {
    if (!me?.user) {
      announce('Sign in to pick a side.', 'info');
      navigate(signInHref());
      return;
    }
    const tx = which === 'yes' ? back : fade;
    const label = `On ${shortName(which === 'yes' ? offerer : taker)}`;
    try {
      await post(`/api/bets/${bet.id}/side`, { side: which, amount: usdUnits(dollars) }, tx.onProgress, label);
      tx.done(sideBetWords(me.user.ensName, which, offerer, taker, dollars));
      onDone?.();
      // "$1 a tap": hold Confirmed for 2 s, then the button is ready again.
      clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => tx.reset(), 2_000);
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, label);
      tx.done(`Side bet not placed: ${why}`, 'error');
    }
  }

  if (blocked) return <p className="card-note">{blocked}</p>;
  return (
    <div className="back-fade" role="group" aria-label={`Side bets on ${nameText(offerer)} vs ${nameText(taker)}`}>
      <TxButton progress={back.progress} action="back" label={`Put $${dollars} on ${offerer}: a side bet`} onClick={() => side('yes')} className="react-button" tone="back" data={{ side: 'yes', bet: bet.id }} block>
        <b className="num">${dollars}</b> on <span className="side-name">{shortName(offerer)}</span>
      </TxButton>
      <TxButton progress={fade.progress} action="fade" label={`Put $${dollars} on ${taker}: a side bet`} onClick={() => side('no')} className="react-button" tone="fade" data={{ side: 'no', bet: bet.id }} block>
        <b className="num">${dollars}</b> on <span className="side-name">{shortName(taker)}</span>
      </TxButton>
    </div>
  );
}

/** A side bet in plain words (D70): "priya put $1 on touch", "priya put $1 on maya". */
export function sideBetWords(viewer: string, side: 'yes' | 'no', offerer: string, taker: string, dollars: number | string): string {
  const amount = typeof dollars === 'number' ? `$${dollars}` : dollars;
  return `${nameText(viewer)} put ${amount} on ${nameText(side === 'yes' ? offerer : taker)}.`;
}
