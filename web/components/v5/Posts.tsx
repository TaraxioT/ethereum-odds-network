// Feed posts, v5 (D81, prototypes/v5/home.html). One anatomy for every post:
// a head (disc, ENS name, a "Job from …" line with one ENS mark, the desk
// record), then the question as a sentence, the price track, three money cells
// (It bets / You bet / you get) and one button that names the outcome. A
// challenge adds PASS. Settled bets, births and prunes are posts too: a
// prune derezzes once, the first time it is seen (a still under reduced motion).

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { FeedInfo, GridCallout } from '../../../core/api';
import { describeOtherSide, describeQuestion, formatPrice } from '../../../core/describe';
import { ensExplorerUrl, etherscanTx } from '../../../core/explorer';
import type { Mark } from '../../../core/grid';
import type { Obituary } from '../../../core/genome';
import { formatUsd, paidOut, payoutFor } from '../../../core/money';
import type { Bet, Offer } from '../../../core/types';
import { remaining, takeQuote } from '../../lib/bets';
import { houseOf, jobLine, netWords } from '../../lib/house';
import { nameText } from '../../lib/names';
import { useSession } from '../../lib/session';
import { trackModel } from '../../lib/standing';
import { formatAgo, formatLeft } from '../../lib/time';
import { announce } from '../Announcer';
import { kindIn, type EnsWrite, type People } from '../cards/data';
import { EnsLink } from '../EnsLink';
import { EnsName } from '../EnsName';
import { IdentityDisc } from '../IdentityDisc';
import { TakeInline } from '../MoneyActions';
import { possessive } from '../Wire';
import { nyOpen } from './Rail';
import { Track } from './Track';

/** One ENS mark: the line after it was read from this name's ENS records. */
export function EnsMark({ name }: { name: string }) {
  return (
    <a className="ensmark" href={ensExplorerUrl(name)} target="_blank" rel="noreferrer" data-action="open-ens-explorer" title={`Read from the ENS records of ${name}`} aria-label={`Read from the ENS records of ${name}, on the ENS explorer`}>
      ENS
    </a>
  );
}

/** "12 posted · 3 taken · up $1.70" for a house agent; the record in words for anyone else. */
function RecLine({ name, people }: { name: string; people: People }) {
  const p = people[name];
  const stats = p?.house?.stats;
  if (stats) {
    const net = netWords(stats.net);
    return (
      <p className="rec">
        <span>
          <b>{stats.posted}</b> posted
        </span>
        <span>
          <b>{stats.taken}</b> taken
        </span>
        <span>
          {net.word} {net.amount && <b className={net.tone ?? undefined}>{net.amount}</b>}
        </span>
      </p>
    );
  }
  const r = p?.record;
  if (!r || r.won + r.lost === 0) return <p className="rec">No settled bets yet</p>;
  const net = netWords(r.net);
  return (
    <p className="rec">
      <span>
        <b>{r.won}</b> won
      </span>
      <span>
        <b>{r.lost}</b> lost
      </span>
      <span>
        {net.word} {net.amount && <b className={net.tone ?? undefined}>{net.amount}</b>}
      </span>
    </p>
  );
}

/** The post head: disc, name, a job or context line, the record, and the clock on the right. */
function Head({ name, people, line, rec = true, clock, kindFallback }: { name: string; people: People; line?: ReactNode; rec?: boolean; clock?: ReactNode; kindFallback?: 'agent' | 'person' }) {
  const kind = kindIn(people, name, kindFallback);
  return (
    <header className="post-head">
      <IdentityDisc name={name} kind={kind} record={people[name]?.record ?? null} house={people[name]?.house ?? null} size={46} />
      <div className="who">
        <EnsName name={name} kind={kind} />
        {line && <p className="job">{line}</p>}
        {rec && <RecLine name={name} people={people} />}
      </div>
      {clock}
    </header>
  );
}

/** The time left on an offer, with a bar that drains (D81: motion only on state change, so no animation here). */
function Clock({ until, from, now, word = 'left' }: { until: number; from: number; now: number; word?: string }) {
  const left = Math.max(0, until - now);
  const t = Math.max(0, Math.min(1, left / Math.max(1, until - from)));
  return (
    <p className="clock" data-bar="" data-hot={left < 60_000 ? '' : undefined} style={{ ['--t' as string]: t.toFixed(3) } as CSSProperties}>
      <time className="num">{formatLeft(left)}</time>
      <small>{word}</small>
    </p>
  );
}

/** "Mon 16:00 New York". */
function nyClose(ms: number): { day: string; hm: string } {
  const d = new Date(ms);
  return {
    day: d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'America/New_York' }),
    hm: d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/New_York' }),
  };
}

/** The asset a question is about (its first feed). */
export function feedOf(o: Offer): string {
  return o.params.template === 'head-to-head' ? o.params.a : o.params.feed;
}

export function OfferPost({
  offer,
  now,
  people,
  viewer,
  prices,
  feeds,
  callout,
  rez,
  onPass,
}: {
  offer: Offer;
  now: number;
  people: People;
  viewer: string | null;
  prices: Record<string, number>;
  feeds: FeedInfo[];
  /** A challenge (D64 callout) aimed at someone. */
  callout?: GridCallout | null;
  rez?: boolean;
  onPass?: (id: string) => void;
}) {
  const who = offer.offerer.ensName;
  const kind = kindIn(people, who, offer.offerer.kind);
  const house = houseOf(who, people[who]?.house, kind);
  const q = describeQuestion(offer.params, offer.deadline, now);
  const quote = takeQuote(offer, remaining(offer));
  const mine = viewer === who;
  const target = callout?.to ?? offer.challengeTo ?? null;
  const exclusiveUntil = callout ? callout.exclusiveUntil : offer.challengeTo ? offer.expiresAt : 0;
  const inWindow = !!target && now < exclusiveUntil && (callout ? callout.status === 'open' : true);
  const forMe = !!target && viewer === target;
  const locked = inWindow && !forMe && !mine;
  const challenge = !!target && (inWindow || forMe);
  const feed = feedOf(offer);
  const info = feeds.find((f) => f.symbol === feed);
  const closed = !!info && !info.marketOpen;
  const model = trackModel(offer.params, prices);
  const other = describeOtherSide(offer.params);
  const asset = info?.label ?? feed.replace('/USD', '');
  const cat = info && info.assetClass !== 'crypto' ? 'stock' : 'crypto';
  const pot = payoutFor(offer.offererStake, offer.takerStake);
  const fee = pot - paidOut(pot);
  const state = mine ? 'mine' : locked ? 'locked' : challenge ? 'challenge' : 'open';

  const line = mine ? (
    'Your odds, open to anyone'
  ) : house.job ? (
    <>
      <EnsMark name={who} />
      {jobLine(house.job)}
    </>
  ) : house.role === 'desk' ? (
    <>
      <EnsMark name={who} />
      The desk agent: it quotes every kind of question
    </>
  ) : house.role === 'department' ? (
    <>
      <EnsMark name={who} />
      A department of the desk
    </>
  ) : kind === 'agent' ? (
    'An agent'
  ) : (
    'Odds from a person'
  );

  const close = closed ? nyClose(offer.deadline) : null;
  const clock = closed ? (
    <p className="clock">
      <time className="num">
        {close!.day} {close!.hm}
      </time>
      <small>New York</small>
    </p>
  ) : (
    <Clock until={inWindow && !forMe ? exclusiveUntil : offer.expiresAt} from={offer.createdAt} now={now} word={forMe && inWindow ? 'to answer' : 'left'} />
  );

  return (
    <article className="post" data-variant={challenge ? 'callout' : 'odds'} data-kind={challenge ? 'challenge' : 'offer'} data-cat={challenge ? `${cat} challenge` : cat} data-id={offer.id} data-state={state} data-offerer={who} data-role={house.role} data-rez={rez ? 'in' : undefined}>
      <Head name={who} people={people} line={line} clock={clock} />
      {challenge && target && (
        <p className="job">
          <span className="chip" data-fact="exclusive">
            {forMe ? 'Challenges you' : `Challenges ${nameText(target)}`}
          </span>
          {inWindow && !forMe && <span className="fine"> Only {nameText(target)} for {formatLeft(exclusiveUntil - now)}</span>}
        </p>
      )}
      {closed && info && (
        <p className="status">
          <span className="chip">{info.assetClass === 'us-equity' ? 'Stock' : info.assetClass === 'metal' ? 'Metal' : 'FX'}</span>
          Closed{info.nextOpen ? ` · opens ${nyOpen(info.nextOpen)}` : ''} · last {formatPrice(feed, info.price)}
        </p>
      )}
      <h2 className="q">
        <Link to={`/offer/${offer.id}`} data-action="open-offer" aria-label={`Open offer: ${q}`}>
          {q}
        </Link>
      </h2>
      {callout?.text && <p className="say">“{callout.text}”</p>}
      {model && <Track model={model} viewerSide={mine ? 'offerer' : 'taker'} words={mine ? { offerer: 'You win', taker: 'It loses' } : { offerer: 'It wins', taker: 'You win' }} frozen={closed} asset={asset} />}
      <dl className="money3">
        {mine ? (
          <>
            <div className="cell" data-fact="stake">
              <dt>You bet</dt>
              <dd className="num">{formatUsd(offer.offererStake)}</dd>
            </div>
            <div className="cell" data-fact="their-stake">
              <dt>The taker bets</dt>
              <dd className="num">{formatUsd(offer.takerStake)}</dd>
            </div>
            <div className="cell cell-get" data-fact="win">
              <dt>The winner gets</dt>
              <dd className="num">{formatUsd(paidOut(pot))}</dd>
            </div>
          </>
        ) : (
          <>
            <div className="cell" data-fact="their-stake">
              <dt>{kind === 'agent' ? 'It bets' : `${nameText(who)} bets`}</dt>
              <dd className="num">{formatUsd(quote.offererPart)}</dd>
            </div>
            <div className="cell" data-fact="stake">
              <dt>You bet</dt>
              <dd className="num">{formatUsd(quote.stake)}</dd>
            </div>
            <div className="cell cell-get" data-fact="win">
              <dt>If {other}, you get</dt>
              <dd className="num">{formatUsd(quote.win)}</dd>
            </div>
          </>
        )}
      </dl>
      {mine ? (
        <p className="done" data-state="shown">
          <span>
            Posted. Waiting for someone to take the other side.{' '}
            <Link className="lnk" to={`/offer/${offer.id}`} data-action="open-offer" aria-label={`Open your offer: ${q}`}>
              See your offer
            </Link>
          </span>
        </p>
      ) : locked ? (
        <button type="button" className="cta" disabled data-action="take-locked" aria-label={`Only ${target} can accept this challenge for ${formatLeft(exclusiveUntil - now)}; then anyone can take it`}>
          Opens to all in <span className="num">{formatLeft(exclusiveUntil - now)}</span>
        </button>
      ) : challenge && forMe ? (
        <div className="row-btns">
          <TakeInline offer={offer} question={q} className="cta stake-button" text={<>Bet {formatUsd(quote.stake)} that {other}</>} />
          <button type="button" className="ghost" data-action="pass-challenge" aria-label={`Pass on the challenge from ${who}`} onClick={() => onPass?.(offer.id)}>
            Pass
          </button>
        </div>
      ) : (
        <TakeInline offer={offer} question={q} className="cta stake-button" text={<>Bet {formatUsd(quote.stake)} that {other}</>} />
      )}
      {closed && !mine && <p className="fine">It settles at that day's close, at the first price published at or after 16:00 New York.</p>}
      <p className="fine">
        The pot is {formatUsd(pot)}. The desk keeps a {formatUsd(fee)} fee.
      </p>
    </article>
  );
}

function TxLink({ hash, what }: { hash: string; what: string }) {
  return (
    <a className="tx-link num" href={etherscanTx(hash)} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open the ${what} transaction ${hash.slice(0, 10)} on Etherscan`}>
      tx {hash.slice(0, 8)}…
    </a>
  );
}

export function SettledPost({ bet, mark, now, people, ens, rez }: { bet: Bet; mark: Mark | null; now: number; people: People; ens: EnsWrite[]; rez?: boolean }) {
  const viewer = useSession().me?.user?.ensName ?? null;
  const o = bet.offer;
  const q = describeQuestion(o.params, bet.deadline, now);
  const pot = payoutFor(o.offererStake, o.takerStake);
  const a = o.offerer.ensName;
  const b = bet.taker.ensName;
  if (bet.status === 'refunded') {
    return (
      <article className="post" data-variant="result" data-kind="settled" data-cat="event" data-id={bet.id} data-state="refunded" data-rez={rez ? 'in' : undefined}>
        <Head
          name={a}
          people={people}
          rec={false}
          line={
            <>
              and <EnsName name={b} kind={kindIn(people, b, bet.taker.kind)} /> were refunded
            </>
          }
          clock={
            <p className="clock">
              <span className="chip">Refunded</span>
            </p>
          }
        />
        <h2 className="q">
          <Link to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Open bet: ${q}`}>
            {q}
          </Link>
        </h2>
        <p className="sub">No price arrived at the deadline, so both stakes went back.</p>
      </article>
    );
  }
  const offererWon = bet.outcome === 'offerer';
  const winner = offererWon ? a : b;
  const loser = offererWon ? b : a;
  return (
    <article className="post" data-variant="result" data-kind="settled" data-cat="event" data-id={bet.id} data-state="won" data-winner={winner} data-rez={rez ? 'in' : undefined}>
      <Head
        name={winner}
        people={people}
        rec={false}
        line={
          <>
            beat <EnsName name={loser} kind={kindIn(people, loser)} />
          </>
        }
        clock={
          <p className="clock">
            <span className="chip" style={{ ['--k' as string]: 'var(--win)' }}>
              Won
            </span>
          </p>
        }
      />
      {/* the viewer's own loss is never a big green number: it shows what they lost, in red */}
      {viewer === loser ? (
        <p className="payout" data-you="lost">
          <b className="num">−{formatUsd(offererWon ? o.takerStake : o.offererStake)}</b>
          <span>you lost · {formatUsd(paidOut(pot))} paid to {nameText(winner)} · {formatAgo(bet.deadline, now)}</span>
        </p>
      ) : (
        <p className="payout" data-you={viewer === winner ? 'won' : undefined}>
          <b className="num">+{formatUsd(paidOut(pot))}</b>
          <span>paid to {viewer === winner ? 'you' : nameText(winner)} · {formatAgo(bet.deadline, now)}</span>
        </p>
      )}
      <p className="say">
        <Link to={`/bet/${bet.id}`} data-action="open-bet" aria-label={`Open bet: ${q}`}>
          {q}
        </Link>
      </p>
      {ens.map((w) => (
        <p key={`${w.name}:${w.key}`} className="ens-diff fine" data-ens-key={w.key} data-name={w.name}>
          {possessive(w.name)} ENS {w.key === 'odds-record' ? 'record' : w.key}: {w.before && <><span className="num">{w.before}</span> → </>}
          <span className="num">{w.after}</span> {w.key === 'odds-record' && <code>{w.key}</code>} <EnsLink name={w.name} />
          {w.txHash && <> <TxLink hash={w.txHash} what="record" /></>}
        </p>
      ))}
      {mark && (
        <p className="ens-diff fine" data-ens-key="marked-by" data-name={mark.on}>
          Written on {possessive(mark.on)} ENS name: beaten by {nameText(mark.by)} <code>marked-by</code> <EnsLink name={mark.on} />
          {mark.txHash && <> <TxLink hash={mark.txHash} what="mark" /></>}
        </p>
      )}
    </article>
  );
}

/** The squares a pruned name breaks into: fixed, so every prune falls the same way. */
const SHARDS: CSSProperties[] = Array.from({ length: 18 }, (_, i) => {
  const r = (n: number) => ((Math.sin(i * 12.9898 + n * 78.233) * 43758.5453) % 1 + 1) % 1;
  return {
    left: `${4 + r(1) * 56}%`,
    top: `${14 + r(2) * 44}px`,
    ['--z' as string]: `${3 + Math.round(r(3) * 5)}px`,
    ['--c' as string]: i % 3 === 0 ? 'var(--ink-3)' : 'var(--loss)',
    ['--o' as string]: (0.5 + r(4) * 0.5).toFixed(2),
    ['--d' as string]: `${1.1 + r(5) * 0.9}s`,
    ['--w' as string]: `${(r(6) * 0.4).toFixed(2)}s`,
    ['--dx' as string]: `${Math.round((r(7) - 0.5) * 80)}px`,
    ['--dy' as string]: `${40 + Math.round(r(8) * 90)}px`,
    ['--r' as string]: `${Math.round((r(9) - 0.5) * 180)}deg`,
  } as CSSProperties;
});

/** Plays once per name per browser tab: a prune derezzes, a birth draws its ring, the first time they are seen. */
const played = new Set<string>();
function usePlayOnce(key: string, fresh: boolean): boolean {
  const [on] = useState(() => fresh && !played.has(key));
  useEffect(() => {
    played.add(key);
  }, [key]);
  return on;
}

export function BirthPost({ agent, parent, reason, at, now, people, fresh }: { agent: string; parent: string; reason?: string; at: number; now: number; people: People; fresh?: boolean }) {
  const anim = usePlayOnce(`birth:${agent}`, !!fresh);
  const house = houseOf(agent, people[agent]?.house, 'agent');
  return (
    <article className="post" data-kind="birth" data-variant="birth" data-cat="event" data-state="born" data-agent={agent} data-anim={anim ? 'on' : undefined}>
      <Head
        name={agent}
        people={people}
        rec={false}
        kindFallback="agent"
        line={
          house.job ? (
            <>
              <EnsMark name={agent} />
              {jobLine(house.job)}
            </>
          ) : (
            <>
              Hired by <EnsName name={parent} kind="agent" />
            </>
          )
        }
        clock={
          <p className="clock">
            {/* a birth is not a result: a white stamp, green stays for wins */}
            <span className="chip" style={{ ['--k' as string]: 'var(--ink)' }}>
              Born
            </span>
          </p>
        }
      />
      {reason && <p className="say">{reason}</p>}
      <p className="sub">
        {house.generation ? `Generation ${house.generation}. ` : ''}It lives while people keep betting with it and it stays up. {formatAgo(at, now)}.
      </p>
    </article>
  );
}

export function PrunePost({ agent, parent, obituary, reason, at, now, people, fresh }: { agent: string; parent: string | null; obituary?: Obituary; reason: string; at: number; now: number; people: People; fresh?: boolean }) {
  const anim = usePlayOnce(`prune:${agent}`, !!fresh);
  const [done, setDone] = useState(!anim);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (!anim) return;
    timer.current = setTimeout(() => setDone(true), 2_400);
    return () => clearTimeout(timer.current);
  }, [anim]);
  const score = obituary ? BigInt(obituary.fitness.score) : null;
  const words = obituary?.cause ?? reason;
  const cause = /^nobody took/i.test(words) ? 'nobody took its bets' : score !== null && score < 0n ? 'it lost money' : 'below the keep line';
  return (
    <article className={done ? (anim ? 'post fade-in' : 'post') : 'post derezzing'} data-kind="prune" data-variant="prune" data-cat="event" data-state="dead" data-agent={agent} data-anim={anim && !done ? 'derez' : undefined}>
      {!done && (
        <span className="shards" aria-hidden="true">
          {SHARDS.map((st, i) => (
            <i key={i} style={st} />
          ))}
        </span>
      )}
      <header className="post-head">
        <IdentityDisc name={agent} kind="agent" size={46} state="dark" house={people[agent]?.house ?? null} />
        <div className="who">
          <EnsName name={agent} kind="agent" gone />
          {parent && (
            <p className="job">
              Pruned by <EnsName name={parent} kind="agent" />
            </p>
          )}
        </div>
        <p className="clock">
          <span className="chip" style={{ ['--k' as string]: 'var(--loss)' }}>
            Pruned
          </span>
        </p>
      </header>
      <p className="cause">
        {score !== null && <b className="num loss">{score < 0n ? `−${formatUsd(-score)}` : formatUsd(score)}</b>}
        {cause}
      </p>
      <p className="sub">
        {words.replace(/\s*Edge .*$/, '')} Its name is no longer renewed.{' '}
        <Link className="lnk" to={`/obituary/${agent}`} data-action="open-obituary" aria-label={`Read the obituary of ${agent}`}>
          Obituary
        </Link>
      </p>
    </article>
  );
}

/** Tell the Wire a challenge was passed (D81: PASS only hides it for you; the window still runs out on its own). */
export function passWords(from: string): string {
  const line = `You passed on ${nameText(from)}'s challenge. It opens to everyone when its window ends.`;
  announce(line);
  return line;
}
