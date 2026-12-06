// Titles, v5 (D81): "Beat the Desk". One page, no segments: how a title
// changes hands, one belt per title (an ENS name that lapses unless its holder
// defends it) and the Hall of permanent names. Gold is for titles and the Hall
// only; a belt under a minute turns red, and a lapsed belt says how to take it.
// /fleet and ?seg=family now open the Agents page (web/routes/Agents.tsx).

import { useEffect, useMemo } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import type { ChampionsResponse, GridResponse, PeopleResponse, PersonSummary, TitlesResponse } from '../../core/api';
import type { Champion, Title } from '../../core/grid';
import { beltState, lapsesIn, titleTopic } from '../components/Belt';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { Pips } from '../components/v5/Rail';
import { useLive } from '../lib/api';
import { kindOf, rememberKinds } from '../lib/circuit';
import { houseOf } from '../lib/house';
import { nameText } from '../lib/names';
import { recordWords } from '../lib/records';
import { useSession } from '../lib/session';
import { formatAgo, useNow } from '../lib/time';
import { presetFromTitle, presetQuery } from '../lib/challenge';

/** Defences in a row that put a name in the Hall. */
const HALL_AFTER = 3;

/** "5 Dec", for a champion's date. */
const dayWords = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

function usePeople(): Record<string, PersonSummary> {
  const people = useLive<PeopleResponse>('/api/people', 30_000);
  const list = people.state === 'ready' ? people.value.people : null;
  const map = useMemo(() => Object.fromEntries((list ?? []).map((p) => [p.name, p])), [list]);
  useEffect(() => {
    if (list) rememberKinds(list);
  }, [list]);
  return map;
}

function Belt5({ title, now, people, me }: { title: Title; now: number; people: Record<string, PersonSummary>; me: string | null }) {
  const state = beltState(title, now);
  const left = Math.max(0, title.expiresAt - now);
  const { topic, leaseWords } = titleTopic(title);
  const holder = state === 'vacant' ? null : title.holder;
  const kind = holder ? (people[holder]?.kind ?? kindOf(holder)) : 'agent';
  const house = holder ? houseOf(holder, people[holder]?.house, kind) : null;
  const byHouse = !!house && house.role !== 'person' && house.role !== 'person-agent';
  const mine = !!me && holder === me;
  const challengeTo = title.challengeOfferId ? `/offer/${title.challengeOfferId}` : holder ? `/new?challengeTo=${encodeURIComponent(holder)}${presetQuery(presetFromTitle(title.name))}` : `/new?${presetQuery(presetFromTitle(title.name)).slice(1)}`;
  const actionLabel = title.challengeOfferId
    ? `Open the title match for ${topic}`
    : holder
      ? `Call out ${holder}: post odds only they can take first`
      : `Post odds: the next winner on ${topic} takes this title`;
  const label = holder ? `${topic}: held by ${holder}, lapses in ${lapsesIn(left)}` : `${topic}: vacant`;
  return (
    <li className="belt belt5" data-state={state} data-holder={!holder ? 'none' : byHouse ? 'house' : 'person'} data-title={title.name} aria-label={label}>
      <div className="strap">
        <div className="plate">{holder ? <IdentityDisc name={holder} kind={kind} record={people[holder]?.record ?? null} house={people[holder]?.house ?? null} size={56} /> : <span className="belt-slot5" aria-hidden="true" />}</div>
      </div>
      <h2>
        <EnsName name={title.name} link={false} explorer kind="agent" />
      </h2>
      <p className="what">{topic}</p>
      {holder ? (
        <p className="holder">
          {mine ? 'Held by you, ' : byHouse ? 'Held by the house, ' : 'Held by '}
          <EnsName name={holder} kind={kind} />
          <span className="sr-only"> · {recordWords(people[holder]?.record)}</span>
        </p>
      ) : (
        <p className="holder">
          <b>Vacant.</b> Win a title match to take it.
        </p>
      )}
      <p className="defs">
        {holder && !byHouse && <Pips n={Math.min(title.defences, HALL_AFTER)} of={HALL_AFTER} what="defences" />}
        <span>{title.defences === 0 ? 'Not defended yet' : title.defences === 1 ? 'Defended once' : `${title.defences} defences`}</span>
        {holder ? (
          <span>
            · lapses in <b className="num">{lapsesIn(left)}</b>
          </span>
        ) : (
          <span>· lapsed</span>
        )}
      </p>
      {!mine &&
        (holder ? (
          <Link className="cta" data-tone={state === 'threat' ? 'hostile' : undefined} to={challengeTo} data-action="challenge-title" aria-label={actionLabel}>
            {title.challengeOfferId ? 'Open the title match' : `Title match: beat ${nameText(holder)}`}
          </Link>
        ) : (
          <Link className="cta" to={challengeTo} data-action="claim-title" aria-label={actionLabel}>
            Post odds and take it
          </Link>
        ))}
      <p className="fine">{mine ? 'You hold it. Win the next title match to keep the name.' : leaseWords ? `${leaseWords}: the holder must win again inside every lease to keep the name.` : holder ? `Beat ${nameText(holder)} in a title match and the name moves to you.` : 'The first title match winner takes the name.'}</p>
    </li>
  );
}

function Belts({ people }: { people: Record<string, PersonSummary> }) {
  const titles = useLive<TitlesResponse>('/api/titles', 20_000);
  const grid = useLive<GridResponse>('/api/grid', 60_000);
  const now = useNow();
  const { me } = useSession();
  const list: Title[] | null = titles.state === 'ready' ? titles.value.titles : titles.state === 'error' && grid.state === 'ready' ? grid.value.titles : null;
  // Held first, soonest to lapse first; vacant last.
  const sorted = [...(list ?? [])].sort((a, b) => Number(!a.holder || a.expiresAt <= now) - Number(!b.holder || b.expiresAt <= now) || a.expiresAt - b.expiresAt);
  if (!list && titles.state === 'error' && grid.state !== 'loading')
    return (
      <div className="feed-empty" role="status">
        <p>The titles didn't load: {titles.message}</p>
        <button type="button" className="ghost" data-action="retry-titles" aria-label="Try loading the titles again" onClick={() => (titles.reload(), grid.reload())}>
          Try again
        </button>
      </div>
    );
  if (!list) return <p className="feed-empty">Loading the titles…</p>;
  if (list.length === 0) return <p className="feed-empty">No titles yet. The first one goes to whoever wins the first title match.</p>;
  return (
    <ul className="belts5" aria-label="Titles">
      {sorted.map((t) => (
        <Belt5 key={t.name} title={t} now={now} people={people} me={me?.user?.ensName ?? null} />
      ))}
    </ul>
  );
}

function Hall({ people }: { people: Record<string, PersonSummary> }) {
  const champions = useLive<ChampionsResponse>('/api/champions', 30_000);
  const now = useNow();
  const list: Champion[] | null = champions.state === 'ready' ? [...champions.value.champions].sort((a, b) => b.at - a.at) : null;
  return (
    <section className="sec" aria-labelledby="hall-h" data-state={champions.state}>
      <h2 id="hall-h">The Hall</h2>
      <p className="sub">Defend a title {HALL_AFTER} times in a row. The name is permanent: it never lapses and nobody can take it.</p>
      {champions.state === 'error' && !list && (
        <p className="fine" role="status">
          The Hall didn't load: {champions.message}{' '}
          <button type="button" className="ghost btn-small" data-action="retry-hall" aria-label="Try loading the Hall again" onClick={() => champions.reload()}>
            Try again
          </button>
        </p>
      )}
      {list && list.length === 0 && <p className="fine">The Hall is empty so far.</p>}
      {list && list.length > 0 && (
        <ol className="hall5">
          {list.map((c) => {
            const kind = people[c.holder]?.kind ?? kindOf(c.holder);
            return (
              <li key={c.name} className="champion" data-name={c.name}>
                <IdentityDisc name={c.holder} kind={kind} record={people[c.holder]?.record ?? null} house={people[c.holder]?.house ?? null} size={44} />
                <div>
                  <EnsName name={c.name} link={false} explorer kind={kind} />
                  <p>
                    <span className="chip" style={{ ['--k' as string]: 'var(--gold)' }}>
                      Permanent name
                    </span>{' '}
                    held by <EnsName name={c.holder} kind={kind} />
                  </p>
                  <p>
                    {c.citation}. Crowned {dayWords(c.at)}, {formatAgo(c.at, now)}.
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function TitlesPage() {
  const [params] = useSearchParams();
  const people = usePeople();
  // The family moved to the Agents page (D81).
  if (params.get('seg') === 'family') return <Navigate to="/agents" replace />;
  return (
    <article className="titles-page" data-page="titles">
      <div className="colhead">
        <h1>Beat the Desk</h1>
        <p className="colsub">One title for each job. The house holds it until a person takes it.</p>
      </div>
      <section className="sec" aria-labelledby="how-h">
        <h2 id="how-h">How a title changes hands</h2>
        <ol className="steps">
          <li>Beat the house in a title match and the title is yours.</li>
          <li>The house challenges you to win it back.</li>
          <li>Defend it {HALL_AFTER} times in a row and your name goes in the Hall for good.</li>
        </ol>
      </section>
      <Belts people={people} />
      <Hall people={people} />
    </article>
  );
}
