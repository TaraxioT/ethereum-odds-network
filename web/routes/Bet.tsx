// A live bet: the two named sides, the price trail running at the deadline
// wall, the countdown, the crowd's side pool, reactions, and the settlement.

import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { BetResponse, PersonSummary } from '../../core/api';
import { assetLabel, describeClaim, describeOtherSide, describeQuestion, formatDeadline, templateName } from '../../core/describe';
import { formatUsd, payoutFor } from '../../core/money';
import { feedsOf } from '../../core/settle';
import type { Party } from '../../core/types';
import { announce } from '../components/Announcer';
import { Countdown } from '../components/Countdown';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { PriceTrail } from '../components/PriceTrail';
import { SettlementBurst } from '../components/SettlementBurst';
import { SidePool } from '../components/SidePool';
import { Reactions, ShareToX, shareText } from '../components/Social';
import { ApiError, useLive } from '../lib/api';
import { useActions } from '../live/actions';
import { ClaimPayout } from '../live/payout';
import { TxStrip, isRunning, useTxProgress } from '../live/progress';
import { betState, leanLine, usdUnits } from '../lib/bets';
import { usePrices } from '../lib/prices';
import { signInHref, useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';

function Side({ party, side, stake, win, claim, people, mark }: { party: Party; side: 'yes' | 'no'; stake: string; win: bigint; claim: string; people: Record<string, PersonSummary>; mark: 'won' | 'lost' | null }) {
  const p = people[party.ensName];
  return (
    <div className="side" data-side={side} data-mark={mark ?? undefined}>
      <IdentityDisc name={party.ensName} kind={party.kind} record={p?.record ?? null} side={side} size={56} mark={mark === 'won' ? 'won' : null} />
      <div className="side-id">
        <span className="side-tag">{side === 'yes' ? 'Yes · offered' : 'No · took it'}</span>
        <EnsName name={party.ensName} side={side} />
        <span className="side-rec">
          {party.kind === 'agent' ? 'agent · ' : ''}
          {p ? `${p.record.won} won of ${p.record.won + p.record.lost}` : 'No record yet'}
        </span>
      </div>
      <div className="side-money">
        <span>
          stakes <b className="num">{formatUsd(stake)}</b>
        </span>
        <span>
          wins <b className="num">{formatUsd(win)}</b> if {claim}
        </span>
      </div>
    </div>
  );
}

/** "this hour" when the deadline is under an hour away, else "by 19:12 UTC". */
function whenWords(deadline: number, now: number): string {
  return deadline > now && deadline - now <= 60 * 60_000 ? 'this hour' : `by ${formatDeadline(deadline, now)}`;
}

export function BetPage() {
  const { id = '' } = useParams();
  const res = useLive<BetResponse>(`/api/bets/${encodeURIComponent(id)}`, 10_000);
  const now = useNow();
  const { me } = useSession();
  const actions = useActions();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const sideTx = useTxProgress();
  const lastStatus = useRef<string | null>(null);

  useEffect(() => {
    if (res.state === 'ready') syncClock(res.value.now);
  }, [res]);

  const bet = res.state === 'ready' ? res.value.bet : null;
  const feeds = bet ? feedsOf(bet.offer.params) : [];
  const span = bet ? bet.deadline - bet.startAt : 0;
  const from = bet ? bet.startAt - Math.max(5 * 60_000, span * 0.25) : 0;
  const series = usePrices(feeds, from, bet ? bet.deadline : null);

  // Announce a settlement that happens while this page is open.
  useEffect(() => {
    if (!bet || res.state !== 'ready') return;
    const prev = lastStatus.current;
    lastStatus.current = bet.status;
    if (prev === 'live' && bet.status === 'settled') {
      const winner = bet.outcome === 'offerer' ? bet.offer.offerer : bet.taker;
      const pot = payoutFor(bet.offer.offererStake, bet.offer.takerStake);
      announce(`Settled: ${winner.ensName} won ${formatUsd(pot)}.${res.value.recordAfter ? ` Record written to ${bet.offer.offerer.ensName}: odds-record ${res.value.recordAfter}.` : ''}`);
    }
    if (prev === 'live' && bet.status === 'refunded') announce(`Refunded: both stakes went back.`);
  }, [bet, res]);

  if (res.state === 'loading') return <p className="muted pad">Loading the bet…</p>;
  if (res.state === 'error' || !bet) {
    return (
      <section className="panel pad" data-state="error">
        <h1>No such bet</h1>
        <p className="muted">{res.state === 'error' ? res.message : ''}</p>
        <Link to="/">Back to the board</Link>
      </section>
    );
  }

  const { people, sidePool, startPrices, reactions, recordAfter } = res.value;
  const viewer = me?.user?.ensName ?? null;
  const state = betState(bet, now, viewer);
  const q = describeQuestion(bet.offer.params, bet.deadline, now);
  const pot = payoutFor(bet.offer.offererStake, bet.offer.takerStake);
  const inBet = viewer === bet.offer.offerer.ensName || viewer === bet.taker.ensName;
  const settled = bet.status === 'settled';
  const winnerSide = settled ? (bet.outcome === 'offerer' ? 'yes' : 'no') : null;

  let blocked: string | null = null;
  if (bet.status !== 'live') blocked = 'This bet is over.';
  else if (inBet) blocked = "You're in this bet; side bets are for the crowd.";
  else if (now >= bet.sideCloseAt) blocked = 'Side bets closed halfway through the bet.';

  async function sideBet(side: 'yes' | 'no', dollars: number) {
    if (!me?.user) {
      announce('Sign in to side-bet.', 'info');
      navigate(signInHref());
      return;
    }
    setBusy(true);
    try {
      const r = await actions.post<{ sidePool: BetResponse['sidePool'] }>(`/api/bets/${bet!.id}/side`, { side, amount: usdUnits(dollars) }, sideTx.onProgress, 'Place the side bet');
      announce(`Side bet placed: $${dollars} on ${side} in ${bet!.id}, with ${side === 'yes' ? bet!.offer.offerer.ensName : bet!.taker.ensName}. The crowd now has ${leanLine(r.sidePool)}.`);
      res.reload();
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      sideTx.fail(why, 'Place the side bet');
      announce(`Side bet not placed: ${why}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="bet-page" data-state={state} data-bet={bet.id}>
      <header className="page-head">
        <Link to="/" className="back" data-action="nav-board" aria-label="Back to the board">
          ← Board
        </Link>
        <p className="eyebrow">
          {templateName(bet.offer.template)} · {feeds.map(assetLabel).join(' vs ')} on Pyth · <span className="state-chip" data-state={state}>{state}</span>
        </p>
        <h1>{q}</h1>
      </header>

      <section className="sides" aria-label="The two sides">
        <Side party={bet.offer.offerer} side="yes" stake={bet.offer.offererStake} win={pot} claim={describeClaim(bet.offer.params)} people={people} mark={settled ? (winnerSide === 'yes' ? 'won' : 'lost') : null} />
        <div className="versus">
          {bet.status === 'live' ? (
            <>
              <span className="lab">{state === 'settling' ? 'Settling' : 'Settles in'}</span>
              <Countdown deadline={bet.deadline} big label="Settles in" />
              <span className="lab num">{formatDeadline(bet.deadline, now)}</span>
            </>
          ) : (
            <>
              <span className="lab">Pot</span>
              <span className="big num">{formatUsd(pot)}</span>
            </>
          )}
        </div>
        <Side party={bet.taker} side="no" stake={bet.offer.takerStake} win={pot} claim={describeOtherSide(bet.offer.params)} people={people} mark={settled ? (winnerSide === 'no' ? 'won' : 'lost') : null} />
      </section>

      <section className="trail-wrap" aria-label="Price trail">
        <PriceTrail
          params={bet.offer.params}
          series={series}
          from={from}
          start={bet.startAt}
          deadline={bet.deadline}
          now={now}
          startPrices={startPrices}
          state={state}
          label={`Price of ${feeds.map(assetLabel).join(' and ')} from the start of the bet to the deadline`}
        />
        {(bet.status === 'settled' || bet.status === 'refunded') && (
          <SettlementBurst
            state={bet.status === 'refunded' ? 'refunded' : state === 'won' ? 'won' : 'lost'}
            winner={settled ? (bet.outcome === 'offerer' ? bet.offer.offerer : bet.taker) : null}
            side={winnerSide}
            payout={pot.toString()}
            offerer={bet.offer.offerer.ensName}
            recordAfter={recordAfter}
            people={people}
          />
        )}
        {settled && me?.data === 'live' && viewer && viewer === (bet.outcome === 'offerer' ? bet.offer.offerer.ensName : bet.taker.ensName) && <ClaimPayout betId={bet.id} name={viewer} />}
      </section>

      <div className="bet-grid">
        <div className="side-col">
        <SidePool
          pool={sidePool}
          yesName={bet.offer.offerer.ensName}
          noName={bet.taker.ensName}
          closesAt={bet.sideCloseAt}
          now={now}
          blocked={blocked}
          busy={busy || isRunning(sideTx.progress)}
          onSideBet={sideBet}
        />
        <TxStrip progress={sideTx.progress} action="side" />
        </div>
        <section className="panel reactions" aria-label="Reactions and sharing">
          <h3>Reactions</h3>
          <Reactions betId={bet.id} counts={reactions} mine={res.value.myReactions ?? []} onChange={res.reload} />
          <div className="share-row">
            <ShareToX
              text={shareText({
                viewer,
                offerer: bet.offer.offerer.ensName,
                taker: bet.taker.ensName,
                claim: describeClaim(bet.offer.params),
                other: describeOtherSide(bet.offer.params),
                when: whenWords(bet.deadline, now),
                offererStake: formatUsd(bet.offer.offererStake),
                takerStake: formatUsd(bet.offer.takerStake),
                pot: formatUsd(pot),
              })}
              url={`${location.origin}/bet/${bet.id}`}
              label={`Share this bet to X: ${bet.offer.offerer.ensName} vs ${bet.taker.ensName}`}
            />
            <span className="muted small">A post with the bet and its link. No images.</span>
          </div>
          {bet.settleTx && (
            <p className="small">
              Settlement transaction <code className="num">{bet.settleTx.slice(0, 10)}…{bet.settleTx.slice(-6)}</code>
            </p>
          )}
        </section>
      </div>
    </article>
  );
}
