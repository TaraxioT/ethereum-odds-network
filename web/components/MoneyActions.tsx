// The money buttons that live inside posts: take an open offer inline, and the
// Back / Fade reactions (one-tap side bets). Each shows the wallet layer's real
// TxProgress on the button (D50); how a stake is paid is decided by the Worker
// from the person's ENS name (D52), so the stake button is all you see.

import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import type { TakeResponse } from '../../core/api';
import { formatUsd } from '../../core/money';
import { shortName } from '../../core/describe';
import type { Bet, Offer } from '../../core/types';
import { ApiError } from '../lib/api';
import { remaining, takeQuote, usdUnits } from '../lib/bets';
import { signInHref, useSession } from '../lib/session';
import { useActions } from '../live/actions';
import { swapWords } from '../live/pay';
import { announce } from './Announcer';
import { TxButton, useTxProgress } from './TxButton';

/** "Stake $2 to win $5": takes the whole open amount of an offer, right here. */
export function TakeInline({ offer, question, tone, onDone, verb = 'Take' }: { offer: Offer; question: string; tone?: 'hostile'; onDone?: (betId: string) => void; /** The button word: Take, Accept. */ verb?: string }) {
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
      announce(`${swapWords(r.swap)}You took ${offer.offerer.ensName}'s offer: stake ${formatUsd(q.stake)} to win ${formatUsd(q.win)}. Bet ${r.bet.id} is live.`);
      // The button holds "Opening the Arena"; the bet is handed over so the Arena draws at once.
      if (onDone) onDone(r.bet.id);
      else navigate(`/bet/${r.bet.id}`, { state: { bet: r.bet } });
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, 'Take the bet');
      announce(`Not taken: ${why}`, 'error');
    }
  }

  return (
    <TxButton progress={tx.progress} action="take" label={label} onClick={take} className="stake-button" tone={tone ?? 'primary'} data={{ offer: offer.id }} heldLabel="Opening the Arena" block>
      <span className="sb-word">{verb}</span> <b className="num">{formatUsd(q.stake)}</b>
    </TxButton>
  );
}

/** Back (side-bet on the offerer, "yes") or Fade (on the taker, "no"), $1 a tap. */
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
      announce('Sign in to back or fade.', 'info');
      navigate(signInHref());
      return;
    }
    const tx = which === 'yes' ? back : fade;
    try {
      await post(`/api/bets/${bet.id}/side`, { side: which, amount: usdUnits(dollars) }, tx.onProgress, which === 'yes' ? 'Back' : 'Fade');
      announce(sideBetWords(me.user.ensName, which, offerer, taker, dollars));
      onDone?.();
      // "$1 a tap": hold Confirmed for 2 s, then the button is ready again.
      clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => tx.reset(), 2_000);
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, which === 'yes' ? 'Back' : 'Fade');
      announce(`Side bet not placed: ${why}`, 'error');
    }
  }

  if (blocked) return <p className="card-note">{blocked}</p>;
  return (
    <div className="back-fade" role="group" aria-label={`Side-bet on ${shortName(offerer)} vs ${shortName(taker)}`}>
      <TxButton progress={back.progress} action="back" label={`Back ${offerer}: side-bet $${dollars} on yes`} onClick={() => side('yes')} className="react-button" tone="back" data={{ side: 'yes', bet: bet.id }} block>
        Back <b className="num">${dollars}</b>
      </TxButton>
      <TxButton progress={fade.progress} action="fade" label={`Fade ${offerer}: side-bet $${dollars} on no, with ${taker}`} onClick={() => side('no')} className="react-button" tone="fade" data={{ side: 'no', bet: bet.id }} block>
        Fade <b className="num">${dollars}</b>
      </TxButton>
    </div>
  );
}

/** A side bet in plain words: "priya backs touch with $1", "priya fades touch with $1, siding with maya". */
export function sideBetWords(viewer: string, side: 'yes' | 'no', offerer: string, taker: string, dollars: number | string): string {
  const amount = typeof dollars === 'number' ? `$${dollars}` : dollars;
  return side === 'yes'
    ? `${shortName(viewer)} backs ${shortName(offerer)} with ${amount}.`
    : `${shortName(viewer)} fades ${shortName(offerer)} with ${amount}, siding with ${shortName(taker)}.`;
}
