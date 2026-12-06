// The Arena (D59): one bet. Two discs face each other over a perspective grid
// floor, the countdown big between them; under them the live price runs as a
// light trail toward the deadline wall, each stretch in the colour of the side
// leading there. Side bets are a split bar with $1 ON TARGETS / $1 ON MAYA. When the bet
// settles while you watch, the winner's ring draws (700ms) and the loser
// derezzes (900ms); the payout and the ENS record write follow in words.
//
// After a take the Arena draws at once from the bet handed over in
// `location.state.bet`, while /api/bets/:id loads the crowd and the records.

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import type { BetMineResponse, BetResponse, PersonSummary } from '../../core/api';
import { assetLabel, describeClaim, describeOtherSide, describeQuestion, formatDeadline, templateName } from '../../core/describe';
import { etherscanTx } from '../../core/explorer';
import { nameText, shortName } from '../lib/names';
import { formatUsd, paidOut, payoutFor } from '../../core/money';
import { feedsOf } from '../../core/settle';
import type { Bet, Party, SidePool as Pool } from '../../core/types';
import { announce, recognise } from '../components/Announcer';
import { Stamp } from '../components/Card';
import { Countdown } from '../components/Countdown';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { ModelTag } from '../components/ModelTag';
import { sideBetWords } from '../components/MoneyActions';
import { PriceTrail } from '../components/PriceTrail';
import { SidePool } from '../components/SidePool';
import { Reactions, ShareToX, shareText } from '../components/Social';
import type { TxHandle } from '../components/TxButton';
import { oddsRecordText } from '../components/Wire';
import { ApiError, getJson, useChainWait, useLive } from '../lib/api';
import { betState, usdUnits } from '../lib/bets';
import { pairColors, rememberKinds } from '../lib/circuit';
import { subscribe } from '../lib/live';
import { usePrices } from '../lib/prices';
import { recordWords } from '../lib/records';
import { signInHref, useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';
import { useActions } from '../live/actions';
import { ClaimPayout, ClaimSide } from '../live/payout';
import { Tug } from '../components/v5/Track';
import { pricesOf, useBoard } from '../lib/board';
import { startUsd, trackModel } from '../lib/standing';

/** The tug of war (D81): one bar, the offerer's share from the left; who would win at this price. */
function ArenaTug({ bet, viewer }: { bet: Bet; viewer: string | null }) {
  const board = useBoard();
  const m = trackModel(bet.offer.params, pricesOf(board), startUsd(bet.startPrices));
  const a = bet.offer.offerer.ensName;
  const b = bet.taker.ensName;
  const ahead = m?.offererAhead ?? null;
  const state = ahead === null ? 'even' : ahead ? 'a' : 'b';
  const verdict = ahead === null ? 'Too close to call' : `${nameText(ahead ? a : b)} would win at ${m!.label}`;
  return (
    <div className="arena-tug" data-state={state} data-you={viewer === a ? 'a' : viewer === b ? 'b' : undefined}>
      <p className="tug-names">
        <span className="side-a">{nameText(a)}</span>
        <span className="side-b">{nameText(b)}</span>
      </p>
      <Tug share={m?.share ?? 0.5} state={state} big label={verdict} you={viewer === a ? 'a' : viewer === b ? 'b' : null} />
      <p className="verdict">{verdict}</p>
    </div>
  );
}

const DISC = 76;

/** A Bet's own start prices are in cents; the trail wants USD. */
function centsToUsd(prices: Record<string, number> | undefined): Record<string, number> | undefined {
  return prices ? Object.fromEntries(Object.entries(prices).map(([k, v]) => [k, v / 100])) : undefined;
}

function Side({ party, side, color, says, stake, wins, people, mark }: { party: Party; side: 'yes' | 'no'; color: string; says: string; stake: string; wins: bigint; people: Record<string, PersonSummary> | null; mark: 'won' | 'lost' | null }) {
  const p = people?.[party.ensName];
  return (
    <div className="side" data-side={side} data-mark={mark ?? undefined} style={{ ['--c' as string]: color } as CSSProperties}>
      <div className="side-disc">
        <IdentityDisc name={party.ensName} kind={party.kind} record={p?.record ?? null} size={DISC} mark={mark} state={mark ? null : 'live'} color={color} />
      </div>
      <div className="side-info">
        <EnsName name={party.ensName} kind={party.kind} />
        <span className="side-rec num" data-state={people ? 'ready' : 'loading'}>
          {people ? recordWords(p?.record) : 'Reading the record…'}
          {party.kind === 'agent' && <ModelTag name={party.ensName} />}
        </span>
        <p className="side-says">
          Says <b>{says}</b>.
        </p>
        <p className="side-money">
          <span>
            Staked <b className="num money">{formatUsd(stake)}</b>
          </span>
          <span>
            Wins <b className="num money">{formatUsd(wins)}</b>
          </span>
        </p>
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
  const location = useLocation();
  const handed = (location.state as { bet?: Bet } | null)?.bet;
  const res = useLive<BetResponse>(`/api/bets/${encodeURIComponent(id)}`, 10_000);
  const waitingForChain = useChainWait(res);
  const now = useNow();
  const { me } = useSession();
  const actions = useActions();
  const navigate = useNavigate();
  const lastStatus = useRef<string | null>(null);
  /** The bet settled while this page was open: play the ring and the derez. */
  const [watchedSettle, setWatchedSettle] = useState(false);
  /** The offerer's odds-record as the settlement wrote it (record.written while watching). */
  const [written, setWritten] = useState<{ value: string; previous?: string } | null>(null);
  /** The pool returned by our own side bet, until the reload catches up. */
  const [poolNow, setPoolNow] = useState<Pool | null>(null);

  const ready = res.state === 'ready' ? res.value : null;
  /** What the signed-in viewer is owed here (side bets, held payouts), read from the chain once the bet is over. */
  const [mine, setMine] = useState<BetMineResponse | null>(null);
  const [mineTick, setMineTick] = useState(0);
  const over = ready ? ready.bet.status !== 'live' : false;
  const signedInLive = me?.data === 'live' && !!me.user;
  useEffect(() => {
    if (!over || !signedInLive) return;
    let alive = true;
    void getJson<BetMineResponse>(`/api/bets/${encodeURIComponent(id)}/mine`)
      .then((m) => alive && setMine(m))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [id, over, signedInLive, mineTick]);
  const bet: Bet | null = ready?.bet ?? (handed && handed.id === id && handed.offer ? handed : null);

  useEffect(() => {
    if (!ready) return;
    syncClock(ready.now);
    rememberKinds(ready.people);
    setPoolNow(null);
  }, [ready]);

  // Settlement events for this bet while watching.
  const offererName = bet?.offer.offerer.ensName ?? null;
  const knownSettleTx = bet?.settleTx ?? null;
  useEffect(() => {
    // Only this bet's record write: the one in its settlement transaction (or, without hashes,
    // the first write after this bet settled while watching), never another bet's.
    let settleTx: string | null = knownSettleTx;
    let settledHere = false;
    return subscribe((e) => {
      if (!e) return;
      if (e.type === 'bet.settled' && e.data.betId === id) {
        setWatchedSettle(true);
        settledHere = true;
        settleTx = e.data.txHash ?? settleTx;
      }
      if (e.type === 'record.written' && e.data.key === 'odds-record' && e.data.name === offererName) {
        const ours = settleTx && e.data.txHash ? e.data.txHash === settleTx : settledHere;
        if (!ours) return;
        settledHere = false;
        setWritten({ value: e.data.value, ...(e.data.previous ? { previous: e.data.previous } : {}) });
      }
    });
  }, [id, offererName, knownSettleTx]);

  // A settlement while this page is open (seen by polling too): say it in words.
  useEffect(() => {
    if (!ready) return;
    const b = ready.bet;
    const prev = lastStatus.current;
    lastStatus.current = b.status;
    if (prev === 'live' && b.status === 'settled') {
      setWatchedSettle(true);
      const win = b.outcome === 'offerer' ? b.offer.offerer : b.taker;
      const lose = b.outcome === 'offerer' ? b.taker : b.offer.offerer;
      recognise(`${nameText(win.ensName)} won ${formatUsd(paidOut(payoutFor(b.offer.offererStake, b.offer.takerStake)))}. ${nameText(lose.ensName)} derezzed.`);
    }
    if (prev === 'live' && b.status === 'refunded') recognise('Refunded: no price arrived at the deadline, so both stakes went back.');
  }, [ready]);

  const feeds = bet ? feedsOf(bet.offer.params) : [];
  const span = bet ? bet.deadline - bet.startAt : 0;
  const from = bet ? bet.startAt - Math.max(5 * 60_000, span * 0.25) : 0;
  const series = usePrices(feeds, from, bet ? bet.deadline : null);

  if (!bet) {
    if (waitingForChain) {
      return (
        <article className="bet-page arena" data-state="waiting" aria-busy="true">
          <div className="arena-skel" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
          <p className="loading" role="status">
            Waiting for the chain: this bet is on its way into a block. It opens here as soon as it is read.
          </p>
        </article>
      );
    }
    if (res.state === 'error') {
      return (
        <section className="arena-missing" data-state="error">
          <h1 className="page-title">No such bet</h1>
          <p className="page-lede">{res.message}</p>
          <div className="arena-missing-act">
            <button type="button" className="btn" data-tone="quiet" data-action="retry" aria-label="Try loading this bet again" onClick={res.reload}>
              Try again
            </button>
            <Link to="/" className="btn" data-action="nav-board" aria-label="Back to the odds">
              Back to the odds
            </Link>
          </div>
        </section>
      );
    }
    return (
      <article className="bet-page arena" data-state="loading" aria-busy="true">
        <div className="arena-skel" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <p className="loading">Opening the Arena…</p>
      </article>
    );
  }

  const people = ready?.people ?? null;
  const sidePool = poolNow ?? ready?.sidePool ?? null;
  const viewer = me?.user?.ensName ?? null;
  const mySide = mine ? (BigInt(mine.side.yes) > 0n ? 'yes' : BigInt(mine.side.no) > 0n ? 'no' : null) : null;
  const state = betState(bet, now, viewer, mySide);
  const sideOwed = mine ? BigInt(mine.side.owed) : 0n;
  const q = describeQuestion(bet.offer.params, bet.deadline, now);
  const pot = payoutFor(bet.offer.offererStake, bet.offer.takerStake);
  const offerer = bet.offer.offerer;
  const taker = bet.taker;
  const inBet = viewer === offerer.ensName || viewer === taker.ensName;
  const settled = bet.status === 'settled';
  const refunded = bet.status === 'refunded';
  const live = bet.status === 'live';
  const [yesColor, noColor] = pairColors({ name: offerer.ensName, kind: offerer.kind }, { name: taker.ensName, kind: taker.kind });
  const winner = settled ? (bet.outcome === 'offerer' ? offerer : taker) : null;
  const yesMark = settled ? (bet.outcome === 'offerer' ? 'won' : 'lost') : null;
  const noMark = settled ? (bet.outcome === 'offerer' ? 'lost' : 'won') : null;
  const recordValue = written?.value ?? ready?.recordAfter;
  const recordText = oddsRecordText(recordValue);
  const recordBefore = oddsRecordText(written?.previous);

  let blocked: string | null = null;
  if (!live) blocked = 'This bet is over.';
  else if (inBet) blocked = "You're in this bet; side bets are for everyone else.";
  else if (now >= bet.sideCloseAt) blocked = 'Side bets closed halfway through the bet.';

  async function sideBet(side: 'yes' | 'no', dollars: number, tx: TxHandle): Promise<boolean> {
    if (!me?.user) {
      announce('Sign in to pick a side.', 'info');
      navigate(signInHref());
      return false;
    }
    const label = `On ${shortName(side === 'yes' ? offerer.ensName : taker.ensName)}`;
    try {
      const r = await actions.post<{ sidePool: BetResponse['sidePool'] }>(`/api/bets/${bet!.id}/side`, { side, amount: usdUnits(dollars) }, tx.onProgress, label);
      tx.done(sideBetWords(me.user.ensName, side, offerer.ensName, taker.ensName, dollars));
      if (r?.sidePool) setPoolNow(r.sidePool);
      res.reload();
      return true;
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, label);
      tx.done(`Side bet not placed: ${why}`, 'error');
      return false;
    }
  }

  const stamp = live ? (state === 'settling' ? 'Settling' : 'Live') : refunded ? 'Refunded' : 'Settled';

  return (
    <article
      className="bet-page arena"
      data-state={state}
      data-bet={bet.id}
      data-settle={settled ? (watchedSettle ? 'watched' : 'still') : undefined}
      style={{ ['--yes' as string]: yesColor, ['--no' as string]: noColor } as CSSProperties}
    >
      <header className="arena-head">
        <div className="arena-top">
          <Link to="/" className="arena-back" data-action="nav-board" aria-label="Back to the odds">
            ← Odds
          </Link>
          <Stamp tone={live ? 'plain' : settled ? 'win' : 'plain'}>{stamp}</Stamp>
        </div>
        <h1 className="arena-q">{q}</h1>
        <p className="arena-meta">
          {templateName(bet.offer.template)} on {feeds.map(assetLabel).join(' and ')}, priced by Pyth.
        </p>
        {!ready && res.state !== 'error' && !waitingForChain && (
          <p className="arena-loading" data-state="loading" role="status">
            Bet is live. Loading the side bets…
          </p>
        )}
        {!ready && waitingForChain && (
          <p className="arena-loading" data-state="waiting" role="status">
            Bet is live. Waiting for the chain to index it before the side bets open here…
          </p>
        )}
        {!ready && res.state === 'error' && !waitingForChain && (
          <p className="arena-loading" data-state="error" role="status">
            Couldn't load this bet ({res.message}). What you see may be out of date.{' '}
            <button type="button" className="link-button" data-action="retry" aria-label="Try loading this bet again" onClick={res.reload}>
              Try again
            </button>
          </p>
        )}
      </header>

      <section className="arena-stage" aria-label="The two sides">
        <div className="arena-floor" aria-hidden="true">
          <div className="floor" />
        </div>
        <div className="faceoff">
          <Side party={offerer} side="yes" color={yesColor} says={describeClaim(bet.offer.params)} stake={bet.offer.offererStake} wins={paidOut(pot)} people={people} mark={yesMark} />
          <div className="arena-clock">
            {live ? (
              <>
                <span className="section-head">{state === 'settling' ? 'Settling' : 'Settles in'}</span>
                <Countdown deadline={bet.deadline} big label="Settles in" />
                <span className="arena-clock-sub num">
                  pot <b className="money">{formatUsd(pot)}</b>
                </span>
              </>
            ) : (
              <>
                <span className="section-head">{refunded ? 'Refunded' : 'Paid'}</span>
                <span className="arena-paid num money">{formatUsd(paidOut(pot))}</span>
                <span className="arena-clock-sub num">{formatDeadline(bet.deadline, now)}</span>
              </>
            )}
          </div>
          <Side party={taker} side="no" color={noColor} says={describeOtherSide(bet.offer.params)} stake={bet.offer.takerStake} wins={paidOut(pot)} people={people} mark={noMark} />
        </div>
        {live && <ArenaTug bet={bet} viewer={viewer} />}

        <div className="trail-wrap">
          <PriceTrail
            params={bet.offer.params}
            series={series}
            from={from}
            start={bet.startAt}
            deadline={bet.deadline}
            now={now}
            startPrices={ready?.startPrices ?? centsToUsd(bet.startPrices)}
            state={state}
            height={200}
            sides={{ yes: yesColor, no: noColor }}
            label={`Price of ${feeds.map(assetLabel).join(' and ')} from the start of the bet to the deadline, coloured by the side leading`}
          />
        </div>
      </section>

      {(settled || refunded) && (
        <section className="settlement" data-state={refunded ? 'refunded' : 'settled'} aria-label="Settlement">
          {winner ? (
            <p className="settle-head">
              Paid <b className="num money">{formatUsd(paidOut(pot))}</b> to <EnsName name={winner.ensName} kind={winner.kind} />.
            </p>
          ) : (
            <p className="settle-head">Refunded. No price arrived at the deadline, so both stakes went back.</p>
          )}
          {recordText && (
            <p className="settle-record">
              <span className="section-head">ENS record</span>
              <span>
                <EnsName name={offerer.ensName} kind={offerer.kind} />: {recordBefore && <span className="muted num">{recordBefore} →</span>} <b className="num">{recordText}</b> <code className="wire-key">odds-record</code>
              </span>
            </p>
          )}
          {settled && me?.data === 'live' && viewer && viewer === winner?.ensName && <ClaimPayout betId={bet.id} name={viewer} paid={paidOut(pot)} held={mine ? BigInt(mine.claimable) : null} />}
          {me?.data === 'live' && viewer && !inBet && sideOwed > 0n && <ClaimSide betId={bet.id} owed={sideOwed} refund={refunded || !sidePool || sidePool.yesTotal === '0' || sidePool.noTotal === '0'} onClaimed={() => setMineTick((t) => t + 1)} />}
        </section>
      )}

      <SidePool pool={sidePool} offerer={offerer} taker={taker} yesColor={yesColor} noColor={noColor} closesAt={bet.sideCloseAt} now={now} blocked={ready ? blocked : 'Loading the side bets…'} people={people ?? undefined} onSideBet={sideBet} />

      <section className="arena-social" aria-label="Reactions and sharing">
        <Reactions betId={bet.id} counts={ready?.reactions ?? {}} mine={ready?.myReactions ?? []} onChange={res.reload} />
        <ShareToX
          text={shareText({
            viewer,
            offerer: offerer.ensName,
            taker: taker.ensName,
            claim: describeClaim(bet.offer.params),
            other: describeOtherSide(bet.offer.params),
            when: whenWords(bet.deadline, now),
            offererStake: formatUsd(bet.offer.offererStake),
            takerStake: formatUsd(bet.offer.takerStake),
            pot: formatUsd(paidOut(pot)),
          })}
          url={`${window.location.origin}/bet/${bet.id}`}
          label={`Share this bet to X: ${offerer.ensName} vs ${taker.ensName}`}
        />
      </section>
      {bet.settleTx && (
        <p className="arena-tx num">
          Settlement transaction{' '}
          <a href={etherscanTx(bet.settleTx)} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open settlement transaction ${bet.settleTx.slice(0, 10)} on Etherscan`}>
            {bet.settleTx.slice(0, 10)}…{bet.settleTx.slice(-6)}
          </a>
        </p>
      )}
    </article>
  );
}
