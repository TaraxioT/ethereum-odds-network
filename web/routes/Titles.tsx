// The Titles tab (D59), three segments:
//  - Titles: one gold belt per title, a name that lapses unless its holder
//    defends it, with a lease bar draining live.
//  - Hall: champions, permanent names, as gold discs set into the floor.
//  - Family: the house agent's family tree (web/components/FleetTile.tsx).
// ?seg=titles|hall|family picks the segment; /fleet opens on Family.

import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { ChampionsResponse, GridResponse, PeopleResponse, PersonSummary, TitlesResponse } from '../../core/api';
import type { Champion, Title } from '../../core/grid';
import { Belt, leaseLength } from '../components/Belt';
import { Card, Stamp } from '../components/Card';
import { EnsName } from '../components/EnsName';
import { FamilyTree } from '../components/FleetTile';
import { FleetLives } from '../components/LifeCards';
import { IdentityDisc } from '../components/IdentityDisc';
import { useLive } from '../lib/api';
import { kindOf, rememberKinds } from '../lib/circuit';
import { recordWords } from '../lib/records';
import { useSession } from '../lib/session';
import { formatAgo, useNow } from '../lib/time';

export type Segment = 'titles' | 'hall' | 'family';
const SEGMENTS: Array<{ id: Segment; label: string; say: string }> = [
  { id: 'titles', label: 'Titles', say: 'A title is an ENS name that lapses unless its holder defends it. Win a title match to take one.' },
  { id: 'hall', label: 'Hall', say: 'Champions get a permanent ENS name that never expires.' },
  { id: 'family', label: 'Family', say: 'Every agent is a real ENS name under the agent that spawned it.' },
];
const isSegment = (s: string | null): s is Segment => s === 'titles' || s === 'hall' || s === 'family';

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

function BeltSkeleton() {
  return (
    <ul className="cards belts" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <li key={i} className="card skel-card">
          <span className="skel skel-line" style={{ width: '22%' }} />
          <span className="skel skel-line skel-big" style={{ width: '70%' }} />
          <span className="skel-row">
            <span className="skel skel-disc" />
            <span className="skel skel-line" style={{ width: '46%' }} />
          </span>
          <span className="skel skel-bar" />
        </li>
      ))}
    </ul>
  );
}

function Belts({ people }: { people: Record<string, PersonSummary> }) {
  const titles = useLive<TitlesResponse>('/api/titles', 20_000);
  // The grid carries title moments (wins and defences) for the lease length, and a fallback list.
  const grid = useLive<GridResponse>('/api/grid', 60_000);
  const now = useNow();
  const { me } = useSession();
  const list: Title[] | null = titles.state === 'ready' ? titles.value.titles : titles.state === 'error' && grid.state === 'ready' ? grid.value.titles : null;
  const moments = grid.state === 'ready' ? grid.value.titleMoments : [];
  const lastDefence = (t: Title) => moments.filter((m) => m.title === t.name && m.kind !== 'lapsed').reduce<number | null>((a, m) => (a === null || m.at > a ? m.at : a), null);
  // Held first, soonest to lapse first; vacant last.
  const sorted = [...(list ?? [])].sort((a, b) => Number(!a.holder || a.expiresAt <= now) - Number(!b.holder || b.expiresAt <= now) || a.expiresAt - b.expiresAt);

  if (!list && titles.state === 'error' && grid.state !== 'loading')
    return (
      <div className="empty" role="status">
        <p>The titles didn't load: {titles.message}</p>
        <button type="button" className="btn btn-small" data-tone="quiet" data-action="retry-titles" aria-label="Try loading the titles again" onClick={() => (titles.reload(), grid.reload())}>
          Try again
        </button>
      </div>
    );
  if (!list) return <BeltSkeleton />;
  if (list.length === 0) return <p className="empty">No titles yet. The first one goes to whoever wins the first title match.</p>;
  return (
    <ul className="cards belts">
      {sorted.map((t) => (
        <Belt key={t.name} title={t} now={now} people={people} lease={leaseLength(t, lastDefence(t))} me={me?.user?.ensName ?? null} />
      ))}
    </ul>
  );
}

function Hall({ people }: { people: Record<string, PersonSummary> }) {
  const champions = useLive<ChampionsResponse>('/api/champions', 30_000);
  const now = useNow();
  // A champion crowned while this page is open (or in the last 15 minutes) sets into the floor.
  const seen = useRef<Set<string> | null>(null);
  const list: Champion[] | null = champions.state === 'ready' ? [...champions.value.champions].sort((a, b) => b.at - a.at) : null;
  if (list && seen.current === null) seen.current = new Set(list.map((c) => c.name));
  const fresh = (c: Champion) => now - c.at < 15 * 60_000 || (seen.current !== null && !seen.current.has(c.name));

  return (
    <section className="hall" aria-label="The Hall" data-state={champions.state}>
      <div className="hall-stage" aria-hidden={list ? undefined : 'true'}>
        <div className="floor hall-floor" aria-hidden="true" />
        <ul className="hall-discs">
          {(list ?? []).slice(0, 5).map((c, i) => (
            <li key={c.name} className="hall-disc" data-anim={fresh(c) ? 'crown' : undefined} style={{ ['--i' as string]: i } as CSSProperties}>
              <IdentityDisc name={c.holder} kind={people[c.holder]?.kind ?? kindOf(c.holder)} record={people[c.holder]?.record ?? null} size={i === 0 ? 72 : 56} color="var(--gold)" />
              <span className="hall-socket" />
            </li>
          ))}
          {!list && [0, 1, 2].map((i) => <li key={i} className="hall-disc skel skel-disc" />)}
        </ul>
      </div>

      {champions.state === 'error' && !list && (
        <div className="empty" role="status">
          <p>The Hall didn't load: {champions.message}</p>
          <button type="button" className="btn btn-small" data-tone="quiet" data-action="retry-hall" aria-label="Try loading the Hall again" onClick={() => champions.reload()}>
            Try again
          </button>
        </div>
      )}
      {list && list.length === 0 && <p className="empty">The Hall is empty. Five straight defences of a title earns the first permanent name.</p>}
      {list && list.length > 0 && (
        <ol className="cards champions">
          {list.map((c) => {
            const kind = people[c.holder]?.kind ?? kindOf(c.holder);
            return (
              <Card key={c.name} variant="champion" as="li" id={c.name} className="champion" state={fresh(c) ? 'fresh' : 'held'} label={`${c.name}, held by ${c.holder}`}>
                <div className="champ-top">
                  <span className="champ-disc">
                    <IdentityDisc name={c.holder} kind={kind} record={people[c.holder]?.record ?? null} size={40} color="var(--gold)" />
                  </span>
                  <div className="champ-id">
                    <h3 className="champ-name">
                      <EnsName name={c.name} link={false} explorer kind={kind} />
                    </h3>
                    <p className="champ-holder">
                      held by <EnsName name={c.holder} kind={kind} />
                    </p>
                  </div>
                </div>
                <p className="champ-cite">{c.citation}.</p>
                <Stamp tone="gold">Permanent name</Stamp>
                <p className="champ-foot num">
                  <span>
                    crowned {dayWords(c.at)} · {formatAgo(c.at, now)}
                  </span>
                  <span>{recordWords(people[c.holder]?.record)}</span>
                </p>
              </Card>
            );
          })}
        </ol>
      )}
    </section>
  );
}

export function TitlesPage({ segment: initial = 'titles' }: { segment?: Segment }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const asked = params.get('seg');
  const segment: Segment = isSegment(asked) ? asked : initial;
  const people = usePeople();
  const head = SEGMENTS.find((s) => s.id === segment)!;

  const pick = (s: Segment) => navigate(`/titles?seg=${s}`, { replace: true });

  return (
    <article className="titles-page" data-segment={segment}>
      <header className="page-head titles-head">
        <h1 className="page-title">{head.label === 'Hall' ? 'The Hall' : head.label}</h1>
        <div className="segments" role="group" aria-label="Titles, the Hall or the family">
          {SEGMENTS.map((s) => (
            <button
              key={s.id}
              type="button"
              className="segment"
              data-action={s.id === 'family' ? 'nav-fleet' : 'segment'}
              data-segment={s.id}
              aria-pressed={segment === s.id}
              aria-label={s.id === 'titles' ? 'Show the titles' : s.id === 'hall' ? 'Show the Hall of champions' : "Show the Desk agent's family tree"}
              onClick={() => pick(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <p className="page-lede">{head.say}</p>
      </header>

      <div className="seg-panel" hidden={segment !== 'titles'}>
        <Belts people={people} />
      </div>
      <div className="seg-panel" hidden={segment !== 'hall'}>
        <Hall people={people} />
      </div>
      <div className="seg-panel" hidden={segment !== 'family'}>
        <p className="family-tree-link">
          <Link to="/tree" className="btn btn-small" data-tone="quiet" data-action="open-tree" aria-label="Open the ENS tree: every name under oddsdesk.eth, as ENS holds it">
            The whole ENS tree
          </Link>
        </p>
        <FamilyTree people={people} />
        <FleetLives />
      </div>
    </article>
  );
}
