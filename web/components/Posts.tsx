// Posts on the Grid. Every post is a character's disc sitting on its own light
// line, which runs down the feed into the next post. A post between two
// characters (a taken bet, a callout, a result) brings the second character's
// line in beside the first and joins them; a callout joins them in amber-red.

import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router';
import type { GridCallout, PersonSummary, TitleMoment } from '../../core/api';
import { assetLabel, describeQuestion, shortName, templateName } from '../../core/describe';
import type { Champion, JournalEntry, Mark, Title } from '../../core/grid';
import { formatUsd, payoutFor } from '../../core/money';
import { feedsOf } from '../../core/settle';
import type { Bet, Offer, PartyKind, SidePool } from '../../core/types';
import { circuitColor, HOSTILE } from '../lib/circuit';
import { formatAgo } from '../lib/time';
import { Countdown } from './Countdown';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';
import { BackFade, TakeInline } from './MoneyActions';

export interface Who {
  name: string;
  kind: PartyKind;
}

export interface PostProps {
  type: string;
  id: string;
  author: Who;
  /** The second character: draws the joined line. */
  other?: Who | null;
  hostile?: boolean;
  template?: string;
  state?: string;
  at: number;
  now: number;
  people: Record<string, PersonSummary>;
  /** "took touch's odds", "thought", "called out leo". */
  verb: ReactNode;
  children?: ReactNode;
  compact?: boolean;
  /** The author's disc state (dark when pruned or lapsed, live while a bet runs). */
  disc?: { mark?: 'won' | 'lost' | null; state?: 'live' | 'dark' | null };
}

export function Post({ type, id, author, other, hostile, template, state, at, now, people, verb, children, compact, disc }: PostProps) {
  const style = {
    ['--c' as string]: circuitColor(author.name, author.kind),
    ...(other ? { ['--c2' as string]: hostile ? HOSTILE : circuitColor(other.name, other.kind) } : {}),
  } as CSSProperties;
  return (
    <li className="post" data-type={type} data-id={id} data-template={template} data-state={state} data-dual={other ? 'true' : undefined} data-hostile={hostile ? 'true' : undefined} data-compact={compact ? 'true' : undefined} style={style}>
      <div className="post-line" aria-hidden="true">
        {other && <i className="post-join" />}
        <IdentityDisc name={author.name} kind={author.kind} record={people[author.name]?.record ?? null} size={compact ? 26 : 40} mark={disc?.mark ?? null} state={disc?.state ?? null} />
      </div>
      <article className="post-body">
        <header className="post-head">
          <EnsName name={author.name} />
          <span className="post-verb">{verb}</span>
          <time className="post-time num" dateTime={new Date(at).toISOString()}>
            {formatAgo(at, now)}
          </time>
        </header>
        {children}
      </article>
    </li>
  );
}

function feedsLine(o: Offer): string {
  return `${templateName(o.template)} on ${feedsOf(o.params).map(assetLabel).join(' and ')}`;
}

/** Open odds, takeable right in the feed. */
export function OfferPost({ offer, now, people, viewer }: { offer: Offer; now: number; people: Record<string, PersonSummary>; viewer: string | null }) {
  const q = describeQuestion(offer.params, offer.deadline, now);
  const mine = viewer === offer.offerer.ensName;
  const locked = offer.challengeTo && viewer !== offer.challengeTo && !mine;
  return (
    <Post
      type="offer"
      id={offer.id}
      template={offer.template}
      state="open"
      author={{ name: offer.offerer.ensName, kind: offer.offerer.kind }}
      at={offer.createdAt}
      now={now}
      people={people}
      verb="posted odds"
    >
      <Link className="post-q" to={`/offer/${offer.id}`} data-action="open-offer" aria-label={`Open offer: ${q}`}>
        {q}
      </Link>
      <p className="post-meta">
        {feedsLine(offer)}. Settles in <Countdown deadline={offer.deadline} />
      </p>
      <div className="post-act">
        {mine ? (
          <span className="post-note">Your odds. Waiting for a taker.</span>
        ) : locked ? (
          <span className="post-note">
            Only <EnsName name={offer.challengeTo!} /> can take this.
          </span>
        ) : (
          <TakeInline offer={offer} question={q} />
        )}
      </div>
    </Post>
  );
}

function Duel({ bet, people, now }: { bet: Bet; people: Record<string, PersonSummary>; now: number }) {
  const o = bet.offer;
  return (
    <div className="duel" aria-label={`${o.offerer.ensName} staked ${formatUsd(o.offererStake)}; ${bet.taker.ensName} staked ${formatUsd(o.takerStake)}`}>
      <span className="duel-side" style={{ ['--c' as string]: circuitColor(o.offerer.ensName, o.offerer.kind) } as CSSProperties}>
        <IdentityDisc name={o.offerer.ensName} kind={o.offerer.kind} record={people[o.offerer.ensName]?.record ?? null} size={22} />
        <b className="num">{formatUsd(o.offererStake)}</b>
      </span>
      <span className="duel-line" aria-hidden="true">
        {bet.status === 'live' ? <Countdown deadline={bet.deadline} /> : <span className="num">{formatUsd(payoutFor(o.offererStake, o.takerStake))}</span>}
      </span>
      <span className="duel-side" data-end="true" style={{ ['--c' as string]: circuitColor(bet.taker.ensName, bet.taker.kind) } as CSSProperties}>
        <b className="num">{formatUsd(o.takerStake)}</b>
        <IdentityDisc name={bet.taker.ensName} kind={bet.taker.kind} record={people[bet.taker.ensName]?.record ?? null} size={22} />
      </span>
    </div>
  );
}

/** A taken bet: the taker's post, joined to the offerer's line. Back / Fade below. */
export function BetPost({ bet, pool, now, people, viewer, onChange }: { bet: Bet; pool: SidePool | null; now: number; people: Record<string, PersonSummary>; viewer: string | null; onChange?: () => void }) {
  const o = bet.offer;
  const q = describeQuestion(o.params, bet.deadline, now);
  const inBet = viewer === o.offerer.ensName || viewer === bet.taker.ensName;
  const blocked = inBet ? "You're in this one." : now >= bet.sideCloseAt ? 'Side bets closed halfway through.' : null;
  const crowd = pool && (pool.yesTotal !== '0' || pool.noTotal !== '0');
  return (
    <Post
      type="bet"
      id={bet.id}
      template={o.template}
      state="live"
      author={{ name: bet.taker.ensName, kind: bet.taker.kind }}
      other={{ name: o.offerer.ensName, kind: o.offerer.kind }}
      at={bet.startAt}
      now={now}
      people={people}
      disc={{ state: 'live' }}
      verb={
        <>
          took <EnsName name={o.offerer.ensName} />
          's odds
        </>
      }
    >
      <Link className="post-q" to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Open bet: ${q}`}>
        {q}
      </Link>
      <Duel bet={bet} people={people} now={now} />
      {crowd && (
        <p className="post-meta crowd">
          The crowd: <b className="num">{formatUsd(pool!.yesTotal)}</b> backing {shortName(o.offerer.ensName)}, <b className="num">{formatUsd(pool!.noTotal)}</b> fading.
        </p>
      )}
      <div className="post-act">
        <BackFade bet={bet} blocked={blocked} onDone={onChange} />
      </div>
    </Post>
  );
}

/** A settled bet: the winner's post; the loser's disc derezzes; the mark is written. */
export function ResultPost({ bet, mark, now, people, recordAfter }: { bet: Bet; mark: Mark | null; now: number; people: Record<string, PersonSummary>; recordAfter?: string }) {
  const o = bet.offer;
  const q = describeQuestion(o.params, bet.deadline, now);
  const pot = payoutFor(o.offererStake, o.takerStake);
  if (bet.status === 'refunded') {
    return (
      <Post type="result" id={bet.id} template={o.template} state="refunded" author={{ name: o.offerer.ensName, kind: o.offerer.kind }} other={{ name: bet.taker.ensName, kind: bet.taker.kind }} at={bet.deadline} now={now} people={people} verb={<>and <EnsName name={bet.taker.ensName} /> were refunded</>}>
        <Link className="post-q" to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Open bet: ${q}`}>
          {q}
        </Link>
        <p className="post-meta">No price arrived at the deadline, so both stakes went back.</p>
      </Post>
    );
  }
  const offererWon = bet.outcome === 'offerer';
  const winner = offererWon ? o.offerer : bet.taker;
  const loser = offererWon ? bet.taker : o.offerer;
  return (
    <Post
      type="result"
      id={bet.id}
      template={o.template}
      state="settled"
      author={{ name: winner.ensName, kind: winner.kind }}
      other={{ name: loser.ensName, kind: loser.kind }}
      at={bet.deadline}
      now={now}
      people={people}
      disc={{ mark: 'won' }}
      verb={
        <>
          beat <EnsName name={loser.ensName} />
        </>
      }
    >
      <Link className="post-q" to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Open bet: ${q}`}>
        {q}
      </Link>
      <div className="result-row">
        <span className="result-loser" aria-hidden="true">
          <IdentityDisc name={loser.ensName} kind={loser.kind} size={30} mark="lost" />
        </span>
        <p className="post-meta">
          Paid <b className="num money">{formatUsd(pot)}</b> to {shortName(winner.ensName)}.
          {mark && (
            <>
              {' '}
              {shortName(mark.on)} now carries {shortName(mark.by)}'s mark.
            </>
          )}
          {recordAfter && (
            <>
              {' '}
              Record on {shortName(o.offerer.ensName)}: <code className="num">{recordAfter}</code>
            </>
          )}
        </p>
      </div>
    </Post>
  );
}

const TRIGGER_WORD: Record<string, string> = {
  'offer.posted': 'a new offer',
  'callout.declined': 'a declined callout',
  heartbeat: 'its own clock',
  'offer.taken': 'an offer taken',
  callout: 'a callout',
  'bet.settled': 'a settlement',
  'price.move': 'a price move',
  'rival.record': "a rival's record",
  'title.lease': 'its title lease',
  mention: 'a mention',
};

/** An agent's thought, from its journal: what woke it, what it saw, what it decided. */
export function ThoughtPost({ entry, now, people }: { entry: JournalEntry; now: number; people: Record<string, PersonSummary> }) {
  const d = entry.priceDeparture;
  return (
    <Post type="thought" id={entry.id} author={{ name: entry.agent, kind: 'agent' }} at={entry.at} now={now} people={people} verb={<>thought, woken by {TRIGGER_WORD[entry.trigger] ?? entry.trigger}</>}>
      <p className="thought-saw">{entry.saw}</p>
      <blockquote className="thought">{entry.thought}</blockquote>
      <p className="thought-foot">
        <code className="thought-action num">{entry.action}</code>
        {d && (
          <span className="thought-price">
            fair <b className="num">{formatUsd(d.fairStake)}</b>, its stake <b className="num">{formatUsd(d.myStake)}</b>. {d.why.replace(/\.\s*$/, '')}.
          </span>
        )}
        {entry.thinkingCost && entry.thinkingCost !== '0' && (
          <span className="thought-cost">
            Thinking cost <b className="num">{BigInt(entry.thinkingCost) < 10_000n ? `$${(Number(entry.thinkingCost) / 1e6).toFixed(3)}` : formatUsd(entry.thinkingCost)}</b>, paid from its winnings.
          </span>
        )}
      </p>
    </Post>
  );
}

/** A callout: a directed offer, in amber-red. Only the target can take it until the window closes. */
export function CalloutPost({ callout, offer, titles, now, people, viewer }: { callout: GridCallout; offer: Offer | null; titles: Title[]; now: number; people: Record<string, PersonSummary>; viewer: string | null }) {
  const title = callout.title ? titles.find((t) => t.name === callout.title) : null;
  const open = callout.status === 'open' && now < callout.exclusiveUntil;
  const q = offer ? describeQuestion(offer.params, offer.deadline, now) : null;
  const fromKind = people[callout.from]?.kind ?? 'agent';
  const toKind = people[callout.to]?.kind ?? 'person';
  return (
    <Post
      type="callout"
      id={callout.offerId}
      template={offer?.template}
      state={callout.status}
      hostile
      author={{ name: callout.from, kind: fromKind }}
      other={{ name: callout.to, kind: toKind }}
      at={callout.at}
      now={now}
      people={people}
      verb={
        <>
          called out <EnsName name={callout.to} />
          {title ? ' for a title' : ''}
        </>
      }
    >
      <blockquote className="callout-text">{callout.text}</blockquote>
      {title && (
        <p className="post-meta">
          Title match: <Link to="/titles" data-action="open-titles" aria-label={`Open the titles: ${title.topic}`}>{title.topic}</Link>, held through {title.defences} defences.
        </p>
      )}
      {q && offer && (
        <Link className="post-q" to={`/offer/${offer.id}`} data-action="open-offer" aria-label={`Open offer: ${q}`}>
          {q}
        </Link>
      )}
      <div className="post-act">
        {open && offer && viewer === callout.to ? (
          <TakeInline offer={offer} question={q!} tone="hostile" />
        ) : open ? (
          <span className="post-note">
            Only {shortName(callout.to)} can take this for <Countdown deadline={callout.exclusiveUntil} />, then anyone can.
          </span>
        ) : callout.status === 'expired' || (callout.status === 'open' && !open) ? (
          offer ? (
            <TakeInline offer={offer} question={q!} />
          ) : (
            <span className="post-note">Expired.</span>
          )
        ) : callout.status === 'accepted' ? (
          <span className="post-note">Accepted. The bet is live.</span>
        ) : callout.status === 'declined' ? (
          <span className="post-note">{shortName(callout.to)} declined, in public.</span>
        ) : null}
      </div>
    </Post>
  );
}

/** A callout turned down in public, with the target's own reason. */
export function DeclinePost({ id, from, to, reason, at, now, people }: { id: string; from: string; to: string; reason: string; at: number; now: number; people: Record<string, PersonSummary> }) {
  return (
    <Post
      type="decline"
      id={id}
      hostile
      author={{ name: to, kind: people[to]?.kind ?? 'agent' }}
      other={{ name: from, kind: people[from]?.kind ?? 'agent' }}
      at={at}
      now={now}
      people={people}
      verb={
        <>
          declined <EnsName name={from} />
          's callout
        </>
      }
    >
      <blockquote className="callout-text">{reason}</blockquote>
    </Post>
  );
}

/** Someone named another in public (a person provoking an agent, or the agent's answer). */
export function MentionPost({ id, from, fromKind, to, text, reply, at, now, people }: { id: string; from: string; fromKind: PartyKind; to: string; text: string; reply: boolean; at: number; now: number; people: Record<string, PersonSummary> }) {
  return (
    <Post
      type="mention"
      id={id}
      author={{ name: from, kind: people[from]?.kind ?? fromKind }}
      other={{ name: to, kind: people[to]?.kind ?? (fromKind === 'agent' ? 'person' : 'agent') }}
      at={at}
      now={now}
      people={people}
      verb={
        <>
          {reply ? 'replied to' : 'to'} <EnsName name={to} />
        </>
      }
    >
      <blockquote className="thought">{text}</blockquote>
    </Post>
  );
}

export function SpawnPost({ id, parent, child, topic, settings, at, now, people }: { id: string; parent: string; child: string; topic: string; settings?: string; at: number; now: number; people: Record<string, PersonSummary> }) {
  return (
    <Post type="spawn" id={id} author={{ name: parent, kind: 'agent' }} other={{ name: child, kind: 'agent' }} at={at} now={now} people={people} verb={<>spawned <EnsName name={child} /></>}>
      <div className="spawn">
        <span className="spawn-disc" style={{ ['--c' as string]: circuitColor(child, 'agent') } as CSSProperties}>
          <IdentityDisc name={child} kind="agent" record={people[child]?.record ?? null} size={44} parent={parent} ticks={0} />
        </span>
        <p className="post-meta">
          For {topic}.{settings && <code className="num spawn-settings">{settings}</code>}
        </p>
      </div>
    </Post>
  );
}

export function PrunePost({ id, agent, reason, at, now, people }: { id: string; agent: string; reason: string; at: number; now: number; people: Record<string, PersonSummary> }) {
  return (
    <Post type="prune" id={id} author={{ name: agent, kind: 'agent' }} at={at} now={now} people={people} disc={{ mark: 'lost' }} verb="was pruned">
      <p className="post-meta">{reason} Its name is not renewed and goes dark.</p>
    </Post>
  );
}

function Belt({ title, now, people }: { title: Title; now: number; people: Record<string, PersonSummary> }) {
  return <TitleBelt title={title} now={now} people={people} compact />;
}

export function TitlePost({ moment, title, now, people }: { moment: TitleMoment; title: Title | null; now: number; people: Record<string, PersonSummary> }) {
  const author = moment.holder ?? moment.from ?? title?.name ?? '';
  const kind = people[author]?.kind ?? 'agent';
  const topic = title?.topic ?? shortName(moment.title);
  const verb =
    moment.kind === 'won' ? (
      <>
        took <b>{topic}</b>
        {moment.from ? (
          <>
            {' '}
            from <EnsName name={moment.from} />
          </>
        ) : null}
      </>
    ) : moment.kind === 'defended' ? (
      <>
        defended <b>{topic}</b>
        {moment.from ? (
          <>
            {' '}
            against <EnsName name={moment.from} />
          </>
        ) : null}
      </>
    ) : (
      <>
        let <b>{topic}</b> lapse
      </>
    );
  return (
    <Post
      type="title"
      id={`${moment.title}:${moment.at}`}
      state={moment.kind}
      author={{ name: author, kind }}
      at={moment.at}
      now={now}
      people={people}
      disc={moment.kind === 'lapsed' ? { state: 'dark' } : {}}
      verb={verb}
    >
      {title && <Belt title={title} now={now} people={people} />}
    </Post>
  );
}

export function ChampionPost({ champion, now, people }: { champion: Champion; now: number; people: Record<string, PersonSummary> }) {
  const kind = people[champion.holder]?.kind ?? 'agent';
  return (
    <Post type="champion" id={champion.name} author={{ name: champion.holder, kind }} at={champion.at} now={now} people={people} disc={{ mark: 'won' }} verb="entered the Hall">
      <p className="champion-cite">{champion.citation}.</p>
      <p className="post-meta">
        A permanent name: <code className="num">{champion.name}</code>
      </p>
    </Post>
  );
}

export function SmallPost({ type, id, who, kind, at, now, people, children }: { type: string; id: string; who: string; kind: PartyKind; at: number; now: number; people: Record<string, PersonSummary>; children: ReactNode }) {
  return <Post type={type} id={id} compact author={{ name: who, kind }} at={at} now={now} people={people} verb={children} />;
}

// ---- belts (titles), shared by the feed and the Titles page ----------------------

/** How long a lease bar spans when full. A title that's defended is renewed for about this long. */
export const LEASE_SPAN = 3 * 24 * 60 * 60_000;
/** Under this, a title is under threat (amber-red). */
export const UNDER_THREAT = 2 * 60 * 60_000;

export function TitleBelt({ title, now, people, compact, children }: { title: Title; now: number; people: Record<string, PersonSummary>; compact?: boolean; children?: ReactNode }) {
  const left = title.expiresAt - now;
  const vacant = !title.holder || left <= 0;
  const threat = !vacant && left < UNDER_THREAT;
  const kind = title.holder ? (people[title.holder]?.kind ?? 'agent') : 'agent';
  const fill = vacant ? 0 : Math.max(0.02, Math.min(1, left / LEASE_SPAN));
  const style = {
    ['--c' as string]: title.holder && !vacant ? circuitColor(title.holder, kind) : 'var(--line-2)',
    ['--lease' as string]: fill,
  } as CSSProperties;
  return (
    <div className="belt" data-state={vacant ? 'vacant' : threat ? 'threat' : 'held'} data-compact={compact ? 'true' : undefined} data-title={title.name} style={style}>
      <div className="belt-plate">
        {title.holder && !vacant ? (
          <IdentityDisc name={title.holder} kind={kind} record={people[title.holder]?.record ?? null} size={compact ? 28 : 44} />
        ) : (
          <IdentityDisc name={title.name} kind="agent" size={compact ? 28 : 44} state="dark" />
        )}
        <div className="belt-id">
          <span className="belt-topic">{title.topic}</span>
          {vacant ? <span className="belt-holder">Vacant. Win a title match to take it.</span> : <span className="belt-holder"><EnsName name={title.holder!} /> {title.defences > 0 ? `· ${title.defences} defences` : '· no defences yet'}</span>}
        </div>
      </div>
      <div className="belt-lease" aria-label={vacant ? 'Lease lapsed' : `Lease ends in ${formatLeftWords(left)}`}>
        <i className="belt-bar" aria-hidden="true" />
        <span className="belt-left num">{vacant ? 'lapsed' : threat ? `lapses in ${formatLeftWords(left)}` : `${formatLeftWords(left)} left`}</span>
      </div>
      {children}
    </div>
  );
}

function formatLeftWords(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ${String(m % 60).padStart(2, '0')} min`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}
