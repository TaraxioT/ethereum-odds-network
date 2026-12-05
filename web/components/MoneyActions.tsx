// The money buttons that live inside posts: take an open offer inline, and the
// Back / Fade reactions (one-tap side bets). Each shows its TxProgress on the
// button; payment mechanics stay hidden (the stake button is all you see).

import { useNavigate } from 'react-router';
import type { MeResponse, TakeResponse } from '../../core/api';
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

/** How a stake is paid, chosen for the person: USDC, or ETH swapped through Uniswap when their USDC is short (live only). */
export function autoPay(me: MeResponse | null, stake: bigint): 'usdc' | 'eth' {
  const usdc = me?.balances?.usdc;
  if (me?.data !== 'live' || usdc === undefined) return 'usdc';
  return BigInt(usdc) < stake ? 'eth' : 'usdc';
}

/** "Stake $2 to win $5": takes the whole open amount of an offer, right here. */
export function TakeInline({ offer, question, tone, onDone }: { offer: Offer; question: string; tone?: 'hostile'; onDone?: (betId: string) => void }) {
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
      const r = await post<TakeResponse>(`/api/offers/${offer.id}/take`, { amount: amount.toString(), pay: autoPay(me, q.stake) }, undefined, tx.report, 'Taking the bet');
      announce(`${swapWords(r.swap)}You took ${offer.offerer.ensName}'s offer: stake ${formatUsd(q.stake)} to win ${formatUsd(q.win)}. Bet ${r.bet.id} is live.`);
      if (onDone) onDone(r.bet.id);
      else navigate(`/bet/${r.bet.id}`);
    } catch (err) {
      announce(`Not taken: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    }
  }

  return (
    <TxButton progress={tx.progress} action="take" label={label} onClick={take} className="stake-button" tone={tone} data={{ offer: offer.id }}>
      <span className="sb-word">Stake</span> <b className="num">{formatUsd(q.stake)}</b> <span className="sb-word">to win</span> <b className="num">{formatUsd(q.win)}</b>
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
      await post(`/api/bets/${bet.id}/side`, { side: which, amount: usdUnits(dollars) }, undefined, tx.report, which === 'yes' ? 'Backing' : 'Fading');
      announce(`Side bet placed: $${dollars} on ${which} in ${bet.id}, ${which === 'yes' ? `backing ${offerer}` : `fading ${offerer}, with ${taker}`}.`);
      onDone?.();
    } catch (err) {
      announce(`Side bet not placed: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    }
  }

  if (blocked) return <p className="post-note">{blocked}</p>;
  return (
    <div className="back-fade" role="group" aria-label={`Side-bet on ${shortName(offerer)} vs ${shortName(taker)}`}>
      <TxButton progress={back.progress} action="back" label={`Back ${offerer}: side-bet $${dollars} on yes`} onClick={() => side('yes')} className="react-button" data={{ side: 'yes', bet: bet.id }}>
        Back <b className="num">${dollars}</b>
      </TxButton>
      <TxButton progress={fade.progress} action="fade" label={`Fade ${offerer}: side-bet $${dollars} on no, with ${taker}`} onClick={() => side('no')} className="react-button" data={{ side: 'no', bet: bet.id }}>
        Fade <b className="num">${dollars}</b>
      </TxButton>
    </div>
  );
}
