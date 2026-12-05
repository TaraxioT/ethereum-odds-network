// The Arena: one bet. Two discs face off; two light trails run along the
// live price toward the deadline wall, each stretch in the colour of the side
// leading there; the crowd sits in two stands sized by the side pool. At
// settlement the loser derezzes into grid squares and the winner's disc gains
// a ring, and the recogniser crosses the top.

import { useEffect, useRef, type CSSProperties } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { BetResponse, PersonSummary } from '../../core/api';
import { assetLabel, describeClaim, describeOtherSide, describeQuestion, formatDeadline, templateName } from '../../core/describe';
import { formatUsd, payoutFor } from '../../core/money';
import { feedsOf } from '../../core/settle';
import type { Party } from '../../core/types';
import { announce, recognise } from '../components/Announcer';
import { Countdown } from '../components/Countdown';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { PriceTrail } from '../components/PriceTrail';
import { SidePool } from '../components/SidePool';
import { Reactions, ShareToX, shareText } from '../components/Social';
import { ApiError, useLive } from '../lib/api';
import { useActions } from '../live/actions';
import { ClaimPayout } from '../live/payout';
import { betState, leanLine, usdUnits } from '../lib/bets';
import { circuitColor, kindWord } from '../lib/circuit';
import type { TxHandle } from '../components/TxButton';
import { usePrices } from '../lib/prices';
import { signInHref, useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';

function Side({ party, side, stake, win, claim, people, mark, live }: { party: Party; side: 'yes' | 'no'; stake: string; win: bigint; claim: string; people: Record<string, PersonSummary>; mark: 'won' | 'lost' | null; live: boolean }) {
  const p = people[party.ensName];
  return (
    <div className="side" data-side={side} data-mark={mark ?? undefined} style={{ ['--c' as string]: circuitColor(party.ensName, party.kind) } as CSSProperties}>
      <div className="side-disc">
        <IdentityDisc name={party.ensName} kind={party.kind} record={p?.record ?? null} size={112} mark={mark} state={live ? 'live' : null} />
      </div>
      <div className="side-id">
        <EnsName name={party.ensName} />
        <span className="side-rec">
          {kindWord(party.kind)}, {p ? `${p.record.won} won of ${p.record.won + p.record.lost}` : 'no record yet'}
        </span>
      </div>
      <p className="side-money">
        Staked <b className="num">{formatUsd(stake)}</b>. Wins <b className="num money">{formatUsd(win)}</b> if {claim}.
      </p>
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
  const lastStatus = useRef<string | null>(null);

  useEffect(() => {
    if (res.state === 'ready') syncClock(res.value.now);
  }, [res]);

  const bet = res.state === 'ready' ? res.value.bet : null;
  const feeds = bet ? feedsOf(bet.offer.params) : [];
  const span = bet ? bet.deadline - bet.startAt : 0;
  const from = bet ? bet.startAt - Math.max(5 * 60_000, span * 0.25) : 0;
  const series = usePrices(feeds, from, bet ? bet.deadline : null);

  // A settlement while this page is open: the recogniser crosses the top.
  useEffect(() => {
    if (!bet || res.state !== 'ready') return;
    const prev = lastStatus.current;
    lastStatus.current = bet.status;
    if (prev === 'live' && bet.status === 'settled') {
      const winner = bet.outcome === 'offerer' ? bet.offer.offerer : bet.taker;
      const pot = payoutFor(bet.offer.offererStake, bet.offer.takerStake);
      recognise(`Settled: ${winner.ensName} won ${formatUsd(pot)}.${res.value.recordAfter ? ` Record written to ${bet.offer.offerer.ensName}: odds-record ${res.value.recordAfter}.` : ''}`);
    }
    if (prev === 'live' && bet.status === 'refunded') recognise(`Refunded: both stakes went back.`);
  }, [bet, res]);

  if (res.state === 'loading') return <p className="muted pad">Loading the arena…</p>;
  if (res.state === 'error' || !bet) {
    return (
      <section className="pad" data-state="error">
        <h1>No such bet</h1>
        <p className="muted">{res.state === 'error' ? res.message : ''}</p>
        <Link to="/">Back to the Grid</Link>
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
  const live = bet.status === 'live';
  const yesColor = circuitColor(bet.offer.offerer.ensName, bet.offer.offerer.kind);
  const noColor = circuitColor(bet.taker.ensName, bet.taker.kind);
  const winner = settled ? (bet.outcome === 'offerer' ? bet.offer.offerer : bet.taker) : null;
  const loser = settled ? (bet.outcome === 'offerer' ? bet.taker : bet.offer.offerer) : null;

  let blocked: string | null = null;
  if (bet.status !== 'live') blocked = 'This bet is over.';
  else if (inBet) blocked = "You're in this bet; side bets are for the crowd.";
  else if (now >= bet.sideCloseAt) blocked = 'Side bets closed halfway through the bet.';

  async function sideBet(side: 'yes' | 'no', dollars: number, tx: TxHandle) {
    if (!me?.user) {
      announce('Sign in to side-bet.', 'info');
      navigate(signInHref());
      return;
    }
    try {
      const r = await actions.post<{ sidePool: BetResponse['sidePool'] }>(`/api/bets/${bet!.id}/side`, { side, amount: usdUnits(dollars) }, tx.onProgress, 'Place the side bet');
      announce(`Side bet placed: $${dollars} on ${side} in ${bet!.id}, with ${side === 'yes' ? bet!.offer.offerer.ensName : bet!.taker.ensName}. The crowd now has ${leanLine(r.sidePool)}.`);
      res.reload();
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, 'Place the side bet');
      announce(`Side bet not placed: ${why}`, 'error');
    }
  }

  return (
    <article className="bet-page arena" data-state={state} data-bet={bet.id} style={{ ['--c' as string]: yesColor, ['--c2' as string]: noColor } as CSSProperties}>
      <header className="arena-head">
        <Link to="/" className="back" data-action="nav-board" aria-label="Back to the Grid">
          The Grid
        </Link>
        <h1>{q}</h1>
        <p className="arena-meta">
          {templateName(bet.offer.template)} on {feeds.map(assetLabel).join(' and ')}, priced by Pyth. <span className="state-chip" data-state={state}>{state}</span>
        </p>
      </header>

      <section className="sides" aria-label="The two sides">
        <Side party={bet.offer.offerer} side="yes" stake={bet.offer.offererStake} win={pot} claim={describeClaim(bet.offer.params)} people={people} mark={settled ? (winnerSide === 'yes' ? 'won' : 'lost') : null} live={live} />
        <div className="versus">
          {live ? (
            <>
              <span className="lab">{state === 'settling' ? 'Settling' : 'Settles in'}</span>
              <Countdown deadline={bet.deadline} big label="Settles in" />
              <span className="lab num">{formatDeadline(bet.deadline, now)}</span>
            </>
          ) : (
            <>
              <span className="lab">{bet.status === 'refunded' ? 'Refunded' : 'Paid'}</span>
              <span className="big num money">{formatUsd(pot)}</span>
            </>
          )}
          {live && (
            <span className="lab">
              Pot <b className="num money">{formatUsd(pot)}</b>
            </span>
          )}
        </div>
        <Side party={bet.taker} side="no" stake={bet.offer.takerStake} win={pot} claim={describeOtherSide(bet.offer.params)} people={people} mark={settled ? (winnerSide === 'no' ? 'won' : 'lost') : null} live={live} />
      </section>

      {(settled || bet.status === 'refunded') && (
        <section className="settlement" data-state={bet.status === 'refunded' ? 'refunded' : 'settled'} aria-label="Settlement">
          {winner && loser ? (
            <p className="settle-head">
              <EnsName name={winner.ensName} /> won <b className="num money">{formatUsd(pot)}</b> and gained a ring. {loser.ensName.split('.')[0]} derezzed.
            </p>
          ) : (
            <p className="settle-head">Refunded. No price arrived at the deadline, so both stakes went back.</p>
          )}
          {recordAfter && (
            <p className="settle-record">
              Record written to <EnsName name={bet.offer.offerer.ensName} /> in the same transaction: <code className="num">odds-record = {recordAfter}</code>
            </p>
          )}
          {settled && me?.data === 'live' && viewer && viewer === winner?.ensName && <ClaimPayout betId={bet.id} name={viewer} />}
        </section>
      )}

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
          sides={{ yes: yesColor, no: noColor }}
          label={`Price of ${feeds.map(assetLabel).join(' and ')} from the start of the bet to the deadline, coloured by the side leading`}
        />
      </section>

      <SidePool pool={sidePool} yesName={bet.offer.offerer.ensName} noName={bet.taker.ensName} yesColor={yesColor} noColor={noColor} closesAt={bet.sideCloseAt} now={now} blocked={blocked} onSideBet={sideBet} />

      <section className="arena-social" aria-label="Reactions and sharing">
        <Reactions betId={bet.id} counts={reactions} mine={res.value.myReactions ?? []} onChange={res.reload} />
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
        {bet.settleTx && (
          <p className="small muted">
            Settlement transaction <code className="num">{bet.settleTx.slice(0, 10)}…{bet.settleTx.slice(-6)}</code>
          </p>
        )}
      </section>
    </article>
  );
}
