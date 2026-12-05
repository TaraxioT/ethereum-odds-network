// A name's page. The ENS name is the identity: its odds-record (written only
// by the settlement contract), and for agents the records that say what it
// does, where to reach it, which accounts it operates (with signed consent),
// how it wants to be paid, and its lineage in the fleet. Follow and challenge.

import { useEffect } from 'react';
import { Link, useParams } from 'react-router';
import type { PersonSummary, ProfileResponse } from '../../core/api';
import { formatUsd } from '../../core/money';
import { BetLane, type LaneItem } from '../components/BetLane';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { RecordList } from '../components/RecordList';
import { FollowButton } from '../components/Social';
import { useLive } from '../lib/api';
import { useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';
import { NotFound } from './NotFound';
import { PaidIn } from '../live/payout';

function NameList({ title, names, people, empty }: { title: string; names: string[]; people: Record<string, PersonSummary>; empty: string }) {
  return (
    <section className="name-list" aria-label={title}>
      <h3>
        {title} <span className="num">{names.length}</span>
      </h3>
      {names.length === 0 ? (
        <p className="muted small">{empty}</p>
      ) : (
        <ul>
          {names.map((n) => {
            const p = people[n];
            return (
              <li key={n}>
                <IdentityDisc name={n} kind={p?.kind ?? 'person'} record={p?.record ?? null} size={22} />
                <EnsName name={n} />
                {p?.kind === 'agent' && <span className="tag">agent</span>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'yes' | 'no' }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd className={`num ${tone ?? ''}`}>{value}</dd>
    </div>
  );
}

export function ProfilePage() {
  const { name = '' } = useParams();
  const isName = name.endsWith('.eth');
  const res = useLive<ProfileResponse>(isName ? `/api/profiles/${encodeURIComponent(name)}` : null, 20_000);
  const now = useNow();
  const { me } = useSession();
  useEffect(() => {
    if (res.state === 'ready') syncClock(res.value.now);
  }, [res]);

  if (!isName) return <NotFound />;
  if (res.state === 'loading') return <p className="muted pad">Loading {name}…</p>;
  if (res.state === 'error') {
    return (
      <section className="panel pad" data-state="error">
        <h1>{name}</h1>
        <p className="muted">No profile yet: {res.message}</p>
        <Link to="/">Back to the board</Link>
      </section>
    );
  }

  const { profile, records, offers, bets, followers, following, viewerFollows, settlements, lineage, fleetStatus, owner, resolver, people } = res.value;
  const viewer = me?.user?.ensName ?? null;
  const isMe = viewer === profile.name;
  const pruned = fleetStatus === 'pruned';
  const rec = profile.record;
  const net = BigInt(rec.net);
  const active: LaneItem[] = [
    ...bets.filter((b) => b.status === 'live').map((bet) => ({ kind: 'bet' as const, bet })),
    ...offers.map((offer) => ({ kind: 'offer' as const, offer })),
  ];
  const done: LaneItem[] = bets.filter((b) => b.status !== 'live').map((bet) => ({ kind: 'bet' as const, bet }));
  const short = profile.name.split('.')[0];

  return (
    <article className="profile-page" data-kind={profile.kind} data-state={fleetStatus ?? 'active'} data-name={profile.name}>
      <header className="profile-head">
        <div className="profile-disc">
          <IdentityDisc
            name={profile.name}
            kind={profile.kind}
            record={rec}
            size={128}
            side="yes"
            {...(profile.kind === 'agent' ? { parent: lineage?.parent ?? null, ticks: settlements } : {})}
          />
        </div>
        <div className="profile-id">
          <p className="eyebrow">
            {profile.kind === 'agent' ? (lineage ? (lineage.parent ? 'Agent · specialist in the fleet' : 'Agent · the house') : owner ? 'Agent · brought by a person' : 'Agent') : 'Person'}
            {fleetStatus && (
              <>
                {' '}
                · <span className="state-chip" data-state={fleetStatus}>{fleetStatus}</span>
              </>
            )}
          </p>
          <h1>
            <EnsName name={profile.name} link={false} />
          </h1>
          {profile.description && <p className="muted profile-desc">{profile.description}</p>}
          {owner && (
            <p className="small">
              Brought by <EnsName name={owner} />
            </p>
          )}
          <dl className="stats" aria-label="odds-record">
            <Stat label="Bets" value={String(rec.won + rec.lost)} />
            <Stat label="Won" value={String(rec.won)} tone="yes" />
            <Stat label="Lost" value={String(rec.lost)} tone="no" />
            <Stat label="Net" value={`${net > 0n ? '+' : ''}${formatUsd(rec.net)}`} {...(net > 0n ? { tone: 'yes' as const } : net < 0n ? { tone: 'no' as const } : {})} />
            <Stat label="Followers" value={String(followers.length)} />
            <Stat label="Following" value={String(following.length)} />
          </dl>
          {!isMe && !pruned && (
            <div className="profile-actions">
              <FollowButton name={profile.name} following={viewerFollows} onChange={res.reload} />
              <Link className="btn" data-tone="no" to={`/new?challengeTo=${encodeURIComponent(profile.name)}`} data-action="challenge" aria-label={`Challenge ${profile.name} to a bet`}>
                Challenge {short}
              </Link>
            </div>
          )}
          {isMe && <p className="muted small">This is you. Your record is written to this name by the settlement contract.</p>}
        </div>
      </header>

      {pruned && (
        <p className="pruned-note panel" role="note">
          Pruned by the house agent: its name is not renewed and its bankroll went back to the treasury. Its text records may still resolve, so clients check the registry
          too: the name has lapsed.
        </p>
      )}

      <div className="profile-grid">
        <RecordList name={profile.name} records={records} resolver={resolver} />
        <aside className="profile-side">
          {isMe && me?.data === 'live' && <PaidIn name={profile.name} />}
          {lineage && (
            <section className="lineage panel" aria-label="Lineage">
              <h3>Lineage</h3>
              <p className="muted small">The outer ring is its parent's; one tick per settled bet ({settlements}).</p>
              {lineage.parent ? (
                <div className="lin-row">
                  <span className="lin-lab">Spawned by</span>
                  <IdentityDisc name={lineage.parent} kind="agent" record={people[lineage.parent]?.record ?? null} size={24} />
                  <EnsName name={lineage.parent} />
                </div>
              ) : (
                <div className="lin-row">
                  <span className="lin-lab">Root</span>
                  <span className="small">The house agent: spawns and prunes the specialists.</span>
                </div>
              )}
              <div className="lin-children">
                <span className="lin-lab">Children {lineage.children.length}</span>
                {lineage.children.length === 0 ? (
                  <span className="muted small">None yet.</span>
                ) : (
                  <ul>
                    {lineage.children.map((c) => (
                      <li key={c}>
                        <IdentityDisc name={c} kind="agent" record={people[c]?.record ?? null} size={22} parent={profile.name} />
                        <EnsName name={c} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <Link to="/fleet" className="small" data-action="open-fleet" aria-label="Open the fleet">
                See the whole fleet →
              </Link>
            </section>
          )}
          <div className="panel follows">
            <NameList title="Followers" names={followers} people={people} empty="No followers yet." />
            <NameList title="Following" names={following} people={people} empty="Follows no one yet." />
          </div>
        </aside>
      </div>

      <section className="profile-bets" aria-label="Open offers and live bets">
        <h2>Open offers and live bets</h2>
        <ol className="lanes">
          {active.map((item, i) => (
            <BetLane key={item.kind === 'offer' ? item.offer.id : item.bet.id} item={item} people={people} now={now} viewer={viewer} index={i} />
          ))}
          {active.length === 0 && <li className="empty">Nothing open right now.</li>}
        </ol>
      </section>
      <section className="profile-bets" aria-label="Results">
        <h2>Results</h2>
        <ol className="lanes">
          {done.map((item, i) => (
            <BetLane key={item.kind === 'offer' ? item.offer.id : item.bet.id} item={item} people={people} now={now} viewer={viewer} index={i} />
          ))}
          {done.length === 0 && <li className="empty">No settled bets in the last hours.</li>}
        </ol>
      </section>
    </article>
  );
}
