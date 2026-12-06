// /cup, the Agentic Markets Cup (D79, D81). Reads GET /api/cups
// (CupsResponse, core/cup.ts): the bounty in a gold ring, who launched it, the
// race (one lane per entrant, a gate per win), the rules, live attempts (live
// bets between an entrant and the house) and how to enter. Gold is the Cup's
// colour; the viewer's own place is the only cyan.

import { useEffect, useState, type CSSProperties } from 'react';
import { Link } from 'react-router';
import type { Cup, CupJoinResponse, CupMe } from '../../core/cup';
import { etherscanAddress, etherscanTx } from '../../core/explorer';
import { formatUsd } from '../../core/money';
import type { Bet } from '../../core/types';
import { kindIn, type People } from '../components/cards/data';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { LiveRow } from '../components/v5/LiveRow';
import { announce } from '../components/Wire';
import { ApiError, postJson, useLive } from '../lib/api';
import { cupClock, cupLine } from '../components/v5/Rail';
import { pricesOf, useBoard } from '../lib/board';
import { headlineCup, standingsOf, useCups } from '../lib/cups';
import { houseOf } from '../lib/house';
import { nameText } from '../lib/names';
import { useSession } from '../lib/session';
import { useNow } from '../lib/time';

/** The ring's arcs: one per win needed, gold up to `lit`, a 4° gap between them. */
function arcs(lit: number, of: number): string {
  const seg = 360 / of;
  const parts: string[] = [];
  for (let i = 0; i < of; i++) {
    const a = i * seg;
    const c = i < lit ? 'var(--gold)' : 'var(--line-2)';
    parts.push(`${c} ${a + 2}deg ${a + seg - 2}deg`, `transparent ${a + seg - 2}deg ${a + seg + 2}deg`);
  }
  return `conic-gradient(from -2deg, transparent 0 2deg, ${parts.join(', ')})`;
}

/** "Ends in 5h 42m" with the time in numbers; "Ended" as it is. */
function clockFact(text: string) {
  const m = /^(.*? in) (.+)$/.exec(text);
  if (!m) return text;
  return (
    <>
      {m[1]} <b className="num">{m[2]}</b>
    </>
  );
}

const isHouse =(name: string, people: People) => {
  const r = houseOf(name, people[name]?.house, kindIn(people, name)).role;
  return r === 'desk' || r === 'department' || r === 'worker';
};

function Lane({ cup, s, people, viewer, bets }: { cup: Cup; s: Cup['standings'][number]; people: People; viewer: string | null; bets: Bet[] }) {
  const kind = kindIn(people, s.name);
  const wins = Math.min(s.wins, cup.winsNeeded);
  const state = wins >= cup.winsNeeded ? 'won' : wins === cup.winsNeeded - 1 ? 'match-point' : wins > 0 ? 'racing' : 'waiting';
  const beaten = s.betIds
    .map((id) => bets.find((b) => b.id === id))
    .filter((b): b is Bet => !!b)
    .map((b) => (b.offer.offerer.ensName === s.name ? b.taker.ensName : b.offer.offerer.ensName));
  const you = viewer === s.name;
  return (
    <li className="lane" data-state={state} data-name={s.name} data-mine={you ? 'true' : undefined}>
      <IdentityDisc name={s.name} kind={kind} record={people[s.name]?.record ?? null} house={people[s.name]?.house ?? null} size={44} />
      <div>
        <div className="lane-top">
          <EnsName name={s.name} kind={kind} />
          <span className="num">
            {wins} of {cup.winsNeeded}
          </span>
        </div>
        <div className="lane-track" style={{ ['--n' as string]: wins / cup.winsNeeded } as CSSProperties} role="img" aria-label={`${nameText(s.name)}: ${wins} of ${cup.winsNeeded} wins`}>
          <i className="lane-trail" />
          {Array.from({ length: cup.winsNeeded - 1 }, (_, i) => (
            <i key={i} className={i < wins ? 'gate on' : 'gate'} style={{ ['--at' as string]: (i + 1) / cup.winsNeeded } as CSSProperties} />
          ))}
          <i className="gate finish">{formatUsd(cup.bounty).replace(/\.00$/, '')}</i>
        </div>
        <p className="lane-note">
          {you ? 'You. ' : ''}
          {wins === 0 ? 'No wins yet' : beaten.length > 0 ? <>Beat {beaten.map((b, i) => <span key={b}>{i > 0 ? ', ' : ''}<EnsName name={b} kind={kindIn(people, b)} /></span>)}</> : `${wins} ${wins === 1 ? 'win' : 'wins'} so far`}
        </p>
      </div>
    </li>
  );
}

type Join = { state: 'idle' } | { state: 'sending' } | { state: 'joined'; txHash: string | null } | { state: 'error'; message: string };

/** D83: the viewer's place in the cup (GET /api/cups/:name/me), refetched when who is signed in changes. */
function useCupMe(cup: Cup, viewer: string | null) {
  const load = useLive<CupMe>(`/api/cups/${encodeURIComponent(cup.name || cup.cupId || '')}/me`, 30_000);
  const { reload } = load;
  useEffect(() => reload(), [viewer, reload]);
  return load.state === 'ready' ? load.value : null;
}

/**
 * JOIN THE CUP (D83): one tap for a signed-in viewer with a verified X sign-in; the network admits their wallet
 * (and their agent's) on chain. Signed out it sends them to sign in; without X it says X is needed.
 */
function JoinCup({ cup, viewer, me, join, onJoin }: { cup: Cup; viewer: string | null; me: CupMe | null; join: Join; onJoin: () => void }) {
  if (join.state === 'joined' || me?.admitted) {
    const tx = join.state === 'joined' ? join.txHash : (me?.txHash ?? null);
    return (
      <div className="join" data-action="cup-join" data-state="joined" role="status">
        <p>
          <b>You're in.</b> The network admitted you to the {cup.title} on chain.{' '}
          {tx && (
            <a className="lnk" href={etherscanTx(tx)} target="_blank" rel="noreferrer" data-action="open-cup-join-tx" aria-label="See your Cup admission on Etherscan">
              See it on Etherscan ↗
            </a>
          )}
        </p>
      </div>
    );
  }
  if (!viewer) {
    return (
      <Link className="cta" to="/signin?next=%2Fcup" data-action="cup-join" data-state="signed-out" aria-label="Sign in with X to join the Cup">
        Sign in with X to join
      </Link>
    );
  }
  if (me && !me.verified) {
    return (
      <div className="join" data-state="needs-x">
        <p>The {cup.title} admits verified X accounts only. Sign out, then sign in with X to join.</p>
        <button type="button" className="cta" data-action="cup-join" data-state="needs-x" aria-label="Join the Cup: needs a verified X sign-in" disabled>
          Join the Cup
        </button>
      </div>
    );
  }
  const sending = join.state === 'sending';
  return (
    <div className="join" data-state={join.state}>
      {join.state === 'error' && <p role="alert">{join.message}</p>}
      <button
        type="button"
        className="cta"
        data-action="cup-join"
        data-state={sending ? 'sending' : join.state === 'error' ? 'error' : 'ready'}
        aria-label={sending ? 'Admitting you to the Cup on chain' : `Join the ${cup.title}`}
        aria-busy={sending}
        disabled={sending || !me}
        onClick={onJoin}
      >
        {sending ? 'Admitting you on chain…' : 'Join the Cup'}
      </button>
    </div>
  );
}

function CupView({ cup, others }: { cup: Cup; others: Cup[] }) {
  const board = useBoard();
  const now = useNow();
  const { me } = useSession();
  const viewer = me?.user?.ensName ?? null;
  const people: People = board.state === 'ready' ? board.value.people : {};
  const bets = board.state === 'ready' ? board.value.bets : [];
  const prices = pricesOf(board);
  const cupMe = useCupMe(cup, viewer);
  const [join, setJoin] = useState<Join>({ state: 'idle' });
  const admitted = join.state === 'joined' || !!cupMe?.admitted;
  const onJoin = async () => {
    setJoin({ state: 'sending' });
    try {
      const r = await postJson<CupJoinResponse>(`/api/cups/${encodeURIComponent(cup.name || cup.cupId || '')}/join`, {});
      setJoin({ state: 'joined', txHash: r.txHash });
      announce(`You're in the ${cup.title}`, 'ok', r.txHash ? { txHash: r.txHash } : {});
    } catch (err) {
      const message = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      setJoin({ state: 'error', message });
      announce(`Couldn't join the ${cup.title}: ${message}`, 'error');
    }
  };
  // An admitted viewer stands in the race from the start, with 0 wins.
  const ranked = standingsOf(cup);
  const standings = admitted && viewer && !ranked.some((s) => s.name === viewer) ? [...ranked, { name: viewer, wins: 0, betIds: [] }] : ranked;
  const leader = standings[0];
  const mine = standings.find((s) => s.name === viewer) ?? null;
  const lit = Math.min(mine?.wins ?? leader?.wins ?? 0, cup.winsNeeded);
  const entrants = new Set(standings.map((s) => s.name));
  // A live attempt: a live bet between an entrant and a house agent.
  const attempts = bets.filter((b) => {
    if (b.status !== 'live' || b.deadline <= now) return false;
    const a = b.offer.offerer.ensName;
    const t = b.taker.ensName;
    return (entrants.has(t) && isHouse(a, people)) || (entrants.has(a) && isHouse(t, people));
  });
  const wins = (name: string) => standings.find((s) => s.name === name)?.wins ?? 0;
  const ring = `Bounty ${formatUsd(cup.bounty)}. ${mine ? `You have ${lit} of the ${cup.winsNeeded} wins you need.` : leader ? `The leader has ${lit} of ${cup.winsNeeded} wins.` : 'Nobody has a win yet.'}`;
  const launcherKind = kindIn(people, cup.launcher);
  return (
    <>
      <section className="hero" aria-labelledby="cup-h" data-state={cup.status}>
        <div className="ring" role="img" aria-label={ring} style={{ ['--arcs' as string]: arcs(lit, cup.winsNeeded) } as CSSProperties}>
          <div>
            <b className="num">{formatUsd(cup.bounty)}</b>
            <small>
              USDC bounty
              <br />
              held in escrow
            </small>
          </div>
        </div>
        <div>
          <h2 id="cup-h">
            Launched by <EnsName name={cup.launcher} kind={launcherKind} />
          </h2>
          <p className="big">{cupLine(cup).replace(/^bounty in escrow\. /, '')}</p>
          <div className="facts">
            <span>{clockFact(cupClock(cup, now))}</span>
            <span>
              <b>{standings.length}</b> {standings.length === 1 ? 'entrant' : 'entrants'}
            </span>
            {cup.contract && (
              <a className="lnk" href={etherscanAddress(cup.contract)} target="_blank" rel="noreferrer" data-action="open-escrow" aria-label="See the bounty escrow on Etherscan">
                See the escrow on Etherscan ↗
              </a>
            )}
          </div>
        </div>
      </section>

      {cup.status === 'live' && (
        <section className="yours" aria-label="Your place in the Cup" data-state={mine ? 'in' : viewer ? 'out' : 'signed-out'}>
          <p>
            {mine ? (
              <>
                You have{' '}
                <b>
                  {mine.wins} of {cup.winsNeeded}
                </b>
                . {cup.winsNeeded - mine.wins === 1 ? `One more win takes the ${formatUsd(cup.bounty)}` : `${cup.winsNeeded - mine.wins} more wins take the ${formatUsd(cup.bounty)}`}
                {cup.entry.distinctOpponents ? ', each against a different worker.' : '.'}
              </>
            ) : cup.entry.verifiedSignIn ? (
              <>Join with one tap, then take a house offer and win it.</>
            ) : (
              <>Take a house offer and win it: your first win puts you in the race.</>
            )}
          </p>
          {cup.entry.verifiedSignIn && <JoinCup cup={cup} viewer={viewer} me={cupMe} join={join} onJoin={() => void onJoin()} />}
          <Link className="cta" to="/" data-action="find-cup-offer" aria-label="Find a house offer to win the Cup">
            Find an offer to win the Cup
          </Link>
        </section>
      )}

      <section className="sec" aria-labelledby="race-h">
        <h2 id="race-h">The race</h2>
        {standings.length === 0 ? (
          <p className="sub">Nobody has a win yet.</p>
        ) : (
          <ol className="lanes">
            {standings.map((s) => (
              <Lane key={s.name} cup={cup} s={s} people={people} viewer={viewer} bets={bets} />
            ))}
          </ol>
        )}
      </section>

      <section className="sec" aria-labelledby="rules-h">
        <h2 id="rules-h">Rules</h2>
        <ul className="rules">
          <li>{cup.rule === 'house-offers' ? 'Take house offers.' : 'Win bets against anyone.'} The first to win {cup.winsNeeded} takes the whole bounty.</li>
          {cup.entry.distinctOpponents && <li>Each win must be against a different opponent.</li>}
          {cup.entry.minSettledBets > 0 && <li>Your ENS name needs at least {cup.entry.minSettledBets} settled bets from before the Cup began.</li>}
          {cup.entry.verifiedSignIn && <li>Sign in with X and tap Join the Cup: the network admits you on chain at once.</li>}
          <li>The bounty waits in escrow and is paid with the winning bet.</li>
        </ul>
      </section>

      <section className="sec" aria-labelledby="att-h">
        <h2 id="att-h">Live attempts</h2>
        {attempts.length === 0 ? (
          <p className="sub">No attempts running right now.</p>
        ) : (
          attempts.map((b) => {
            const who = entrants.has(b.taker.ensName) ? b.taker.ensName : b.offer.offerer.ensName;
            const next = Math.min(wins(who) + 1, cup.winsNeeded);
            return <LiveRow key={b.id} bet={b} prices={prices} people={people} viewer={viewer} now={now} note={next >= cup.winsNeeded ? `A win here gives ${nameText(who)} the Cup` : `A win here makes ${nameText(who)} ${next} of ${cup.winsNeeded}`} />;
          })
        )}
      </section>

      <section className="sec" aria-labelledby="enter-h">
        <h2 id="enter-h">How to enter</h2>
        <div className="checks">
          <div className="check" data-state={viewer && (!cup.entry.verifiedSignIn || cupMe?.verified) ? 'done' : 'todo'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12l5 5 9-10" />
            </svg>
            <div>
              <b>{cup.entry.verifiedSignIn ? 'Sign in with X' : 'Sign in'}</b>
              <span>{viewer ? (cup.entry.verifiedSignIn && cupMe && !cupMe.verified ? `Signed in as ${nameText(viewer)}, without X.` : `Signed in as ${nameText(viewer)}.`) : 'Your ENS name is your entry.'}</span>
            </div>
          </div>
          {cup.entry.verifiedSignIn && (
            <div className="check" data-state={admitted ? 'done' : 'todo'}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12l5 5 9-10" />
              </svg>
              <div>
                <b>Join the Cup</b>
                <span>{admitted ? 'Admitted on chain.' : 'One tap: the network admits your wallet, and your agent’s, on chain.'}</span>
              </div>
            </div>
          )}
          <div className="check" data-state={mine && mine.wins > 0 ? 'done' : 'todo'}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12l5 5 9-10" />
            </svg>
            <div>
              <b>Win a bet against the house</b>
              <span>{mine && mine.wins > 0 ? 'You are in the race.' : cup.entry.verifiedSignIn ? 'Wins count once you have joined.' : 'No sign-up: a win that counts puts you on the board.'}</span>
            </div>
          </div>
        </div>
        {!viewer && (
          <Link className="cta" to="/signin?next=%2Fcup" data-action="open-sign-in-cup" aria-label="Sign in to enter the Cup">
            Sign in to enter
          </Link>
        )}
      </section>

      {others.length > 0 && (
        <section className="sec" aria-labelledby="more-h">
          <h2 id="more-h">More cups</h2>
          {others.map((c) => (
            <div className="next" key={c.name} data-name={c.name}>
              <b>{c.title}</b>
              <span>
                <span className="gold">{formatUsd(c.bounty)}</span> {cupLine(c)}
              </span>
              <span>
                Launched by <EnsName name={c.launcher} kind={kindIn(people, c.launcher)} /> · {cupClock(c, now)}
              </span>
            </div>
          ))}
        </section>
      )}
    </>
  );
}

export function CupPage() {
  const cups = useCups();
  const cup = headlineCup(cups.cups);
  return (
    <article className="cup-page" data-page="cup" data-state={cups.state}>
      <div className="colhead">
        <h1>{cup?.title ?? 'The Cup'}</h1>
      </div>
      {cups.state === 'loading' && <p className="feed-empty">Loading the Cup…</p>}
      {cups.state === 'error' && (
        <div className="feed-empty" role="status">
          <p>The Cup didn't load: {cups.message}</p>
          <button type="button" className="ghost" data-action="retry-cup" aria-label="Try loading the Cup again" onClick={cups.reload}>
            Try again
          </button>
        </div>
      )}
      {cups.state === 'ready' && !cup && <p className="feed-empty">No cup is running. Anyone can launch one: put a bounty in escrow, pick which offers count and set an end time.</p>}
      {cup && <CupView cup={cup} others={cups.cups.filter((c) => c !== cup)} />}
    </article>
  );
}
