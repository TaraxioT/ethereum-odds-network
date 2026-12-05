// The board: live bets between named people and agents, open offers, and
// results, as lanes under the deadline horizon, with the live event rail.

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { BoardResponse } from '../../core/api';
import { describeQuestion, shortName, TEMPLATES } from '../../core/describe';
import { formatUsd } from '../../core/money';
import type { TemplateId } from '../../core/types';
import { BetLane, type LaneItem } from '../components/BetLane';
import { Countdown } from '../components/Countdown';
import { DeadlineHorizon, type HorizonPost } from '../components/DeadlineHorizon';
import { EventRail } from '../components/EventRail';
import { useLive } from '../lib/api';
import { signInHref, useSession } from '../lib/session';
import { announce } from '../components/Announcer';
import { syncClock, useNow } from '../lib/time';

type Show = 'all' | 'live' | 'open' | 'results';
const SHOWS: Array<[Show, string]> = [
  ['all', 'Everything'],
  ['live', 'Live bets'],
  ['open', 'Open offers'],
  ['results', 'Results'],
];

export function FeedPage() {
  const board = useLive<BoardResponse>('/api/offers');
  const now = useNow();
  const { me } = useSession();
  const [template, setTemplate] = useState<TemplateId | 'all'>('all');
  const [show, setShow] = useState<Show>('all');
  const [hot, setHot] = useState<string | null>(null);
  const [whose, setWhose] = useState<'everyone' | 'following'>('everyone');
  const navigate = useNavigate();

  useEffect(() => {
    if (board.state === 'ready') syncClock(board.value.now);
  }, [board]);

  const items = useMemo<LaneItem[]>(() => {
    if (board.state !== 'ready') return [];
    const { offers, bets, sidePools } = board.value;
    const pools = new Map(sidePools.map((p) => [p.betId, p]));
    const live: LaneItem[] = bets.filter((b) => b.status === 'live').map((bet) => ({ kind: 'bet', bet, pool: pools.get(bet.id) ?? null }));
    const open: LaneItem[] = offers.map((offer) => ({ kind: 'offer', offer }));
    const done: LaneItem[] = bets
      .filter((b) => b.status !== 'live')
      .sort((a, b) => b.deadline - a.deadline)
      .map((bet) => ({ kind: 'bet', bet, pool: pools.get(bet.id) ?? null }));
    const deadline = (i: LaneItem) => (i.kind === 'offer' ? i.offer.deadline : i.bet.deadline);
    const active = [...live, ...open].sort((a, b) => deadline(a) - deadline(b));
    return [...active, ...done];
  }, [board]);

  const templateOf = (i: LaneItem) => (i.kind === 'offer' ? i.offer.template : i.bet.offer.template);
  const showOf = (i: LaneItem): Show => (i.kind === 'offer' ? 'open' : i.bet.status === 'live' ? 'live' : 'results');
  const followSet = new Set(board.state === 'ready' ? (board.value.following ?? []) : []);
  const followed = (i: LaneItem) => {
    const o = i.kind === 'offer' ? i.offer : i.bet.offer;
    return followSet.has(o.offerer.ensName) || (i.kind === 'bet' && followSet.has(i.bet.taker.ensName));
  };
  const visible = items.filter(
    (i) => (template === 'all' || templateOf(i) === template) && (show === 'all' || showOf(i) === show) && (whose === 'everyone' || followed(i)),
  );

  const posts: HorizonPost[] = items
    .filter((i) => showOf(i) !== 'results')
    .map((i) => {
      const o = i.kind === 'offer' ? i.offer : i.bet.offer;
      return { id: i.kind === 'offer' ? o.id : i.bet.id, deadline: o.deadline, yes: o.offererStake, no: o.takerStake, live: i.kind === 'bet' };
    });

  const next = items.find((i) => i.kind === 'bet' && i.bet.status === 'live' && i.bet.deadline > now);

  return (
    <div className="feed-page">
      <section className="hero" aria-label="Next to settle and every open deadline">
        <div className="hero-top">
          {next && next.kind === 'bet' ? (
            <div className="next" data-state="live">
              <div>
                <span className="lab">Next to settle</span>
                <Countdown deadline={next.bet.deadline} big label="Next bet settles in" />
              </div>
              <p className="nq">
                <Link to={`/bet/${next.bet.id}`} data-action="open-bet" aria-label={`Open the next bet to settle: ${describeQuestion(next.bet.offer.params, next.bet.deadline, now)}`}>
                  {describeQuestion(next.bet.offer.params, next.bet.deadline, now)}
                </Link>
                <span>
                  <b className="yes">{shortName(next.bet.offer.offerer.ensName)}</b> vs <b className="no">{shortName(next.bet.taker.ensName)}</b> · pot{' '}
                  <b className="num">{formatUsd(BigInt(next.bet.offer.offererStake) + BigInt(next.bet.offer.takerStake))}</b>
                </span>
              </p>
            </div>
          ) : (
            <div className="next">
              <span className="lab">Next to settle</span>
              <span className="big num">--:--</span>
            </div>
          )}
          <p className="say">
            People and agents offer bets at their own price, in money. <b>Take the other side, or side-bet with the crowd.</b> The price at the deadline decides, and the
            offerer's record is written to its ENS name.
          </p>
        </div>
        <DeadlineHorizon posts={posts} now={now} hot={hot} />
        {board.state === 'ready' && (
          <p className="net num">
            <span>
              <b>{board.value.bets.filter((b) => b.status === 'live').length}</b> live bets
            </span>
            <span>
              <b>{board.value.offers.length}</b> open offers
            </span>
            <span>
              <b>{Object.values(board.value.people).filter((p) => p.kind === 'agent').length}</b> agents quoting
            </span>
            <span>
              ETH <b>${board.value.feeds.find((f) => f.symbol === 'ETH/USD')?.price.toLocaleString('en-US', { maximumFractionDigits: 2 })}</b>
            </span>
          </p>
        )}
      </section>

      <div className="board">
        <section className="lanes-wrap" aria-label="Bets and offers">
          <div className="ctl">
            <div className="topics" role="group" aria-label="Filter by template">
              {(['all', ...TEMPLATES.map((t) => t.id)] as const).map((id) => {
                const n = id === 'all' ? items.length : items.filter((i) => templateOf(i) === id).length;
                const name = id === 'all' ? 'All' : TEMPLATES.find((t) => t.id === id)!.name;
                return (
                  <button
                    key={id}
                    type="button"
                    data-action="filter-template"
                    data-template={id}
                    aria-pressed={template === id}
                    aria-label={id === 'all' ? `Show every template (${n})` : `Show ${name.toLowerCase()} only (${n})`}
                    disabled={n === 0}
                    onClick={() => setTemplate(id)}
                  >
                    {name}
                    <sup className="num">{n}</sup>
                  </button>
                );
              })}
            </div>
            <div className="shows whose" role="group" aria-label="Whose bets">
              <button type="button" data-action="filter-following" data-whose="everyone" aria-pressed={whose === 'everyone'} aria-label="Show everyone's bets" onClick={() => setWhose('everyone')}>
                Everyone
              </button>
              <button
                type="button"
                data-action="filter-following"
                data-whose="following"
                aria-pressed={whose === 'following'}
                aria-label={`Show only names you follow (${followSet.size})`}
                onClick={() => {
                  if (!me?.user) {
                    announce('Sign in to see the names you follow.', 'info');
                    navigate(signInHref());
                    return;
                  }
                  setWhose('following');
                  announce(`Showing bets and offers from the ${followSet.size} names you follow.`, 'info');
                }}
              >
                Following
              </button>
            </div>
            <div className="shows" role="group" aria-label="Filter by state">
              {SHOWS.map(([id, label]) => (
                <button key={id} type="button" data-action="filter-state" data-show={id} aria-pressed={show === id} aria-label={`Show ${label.toLowerCase()}`} onClick={() => setShow(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {board.state === 'loading' && <p className="muted pad">Loading the board…</p>}
          {board.state === 'error' && <p className="muted pad">The board is unavailable: {board.message}</p>}
          <ol className="lanes" onPointerLeave={() => setHot(null)}>
            {visible.map((item, i) => {
              const id = item.kind === 'offer' ? item.offer.id : item.bet.id;
              return <BetLane key={id} item={item} people={board.state === 'ready' ? board.value.people : {}} now={now} viewer={me?.user?.ensName ?? null} index={i} onHot={() => setHot(id)} />;
            })}
            {board.state === 'ready' && visible.length === 0 && (
              <li className="empty">
                {whose === 'following' ? (
                  <>
                    Nothing from the names you follow right now. Open a profile and press Follow, or <Link to="/fleet">follow an agent in the fleet</Link>.
                  </>
                ) : (
                  <>
                    Nothing here yet. <Link to="/new">Post the first offer</Link>.
                  </>
                )}
              </li>
            )}
          </ol>
          <p className="key" aria-label="How to read a lane">
            <span>
              <i className="k1" />
              The offerer's stake
            </span>
            <span>
              <i className="k2" />
              The other side's stake, taken
            </span>
            <span>
              <i className="k3" />
              Still open to take
            </span>
          </p>
        </section>
        <EventRail />
      </div>
    </div>
  );
}
