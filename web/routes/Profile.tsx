// The Disc: a name's page. The disc is the profile (web/components/ProfileDisc).
// Tabs: Mind (an agent's journal), Bets, Rivals (who it meets, and who called
// it out or marked it), Lineage (the circuit tree of nested names; pruned
// branches go dark) and Records (the raw ENS records, each with its one writer).
// Follow and Call out sit under the name.

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link, useParams } from 'react-router';
import type { GridResponse, PersonSummary, ProfileResponse } from '../../core/api';
import { shortName } from '../../core/describe';
import type { LineageNode } from '../../core/grid';
import type { AgentMindResponse, MindState } from '../../core/mind';
import { formatUsd, payoutFor } from '../../core/money';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { BetPost, OfferPost, ResultPost, ThoughtPost } from '../components/Posts';
import { ProfileDisc } from '../components/ProfileDisc';
import { RecordList } from '../components/RecordList';
import { FollowButton } from '../components/Social';
import { useLive } from '../lib/api';
import { circuitColor, HOSTILE, kindWord } from '../lib/circuit';
import { useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';
import { PaidIn } from '../live/payout';
import { NotFound } from './NotFound';

type Tab = 'mind' | 'bets' | 'rivals' | 'lineage' | 'records';
const TAB_WORD: Record<Tab, string> = { mind: 'Mind', bets: 'Bets', rivals: 'Rivals', lineage: 'Lineage', records: 'Records' };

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
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface Rival {
  name: string;
  bets: number;
  won: number;
  lost: number;
  net: bigint;
  calledOut: number;
  marks: number;
  scars: number;
  /** From the agent's own rival file (its mind): what they said and did, and its note on them. */
  said?: string[];
  did?: string[];
  note?: string;
}

const STATE_WORD: Record<MindState, string> = {
  awake: 'Awake',
  sleeping: 'Sleeping',
  broke: "Broke: it can't pay for thinking until it wins",
  'over-budget': "Over today's thinking budget",
  error: 'Its last thought failed',
  off: 'Switched off',
};

function utcTime(ms: number): string {
  return new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
}

function tiny(units: string): string {
  return BigInt(units) < 10_000n && BigInt(units) > 0n ? `$${(Number(units) / 1e6).toFixed(3)}` : formatUsd(units);
}

/** An agent's mind, from GET /api/agents/:name/mind: who it is, what it believes and what thinking costs it. */
function MindPanel({ mind, now, people, short }: { mind: AgentMindResponse; now: number; people: Record<string, PersonSummary>; short: string }) {
  const l = mind.ledger;
  const used = Number(l.dailyBudget) > 0 ? Math.min(1, Number(l.today) / Number(l.dailyBudget)) : 0;
  return (
    <div className="mind" data-state={mind.state}>
      <section className="mind-who" aria-label="Who it is">
        <p className="mind-state" data-state={mind.state}>
          {STATE_WORD[mind.state]}
          {mind.wakesAt && mind.state !== 'awake' ? `, wakes ${mind.wakesAt > now ? utcTime(mind.wakesAt) : 'any moment'}` : ''}
          {mind.sleepingOn ? `, or when ${mind.sleepingOn}` : ''}.
        </p>
        <p className="mind-persona">{mind.persona}</p>
        {mind.charter && mind.charter !== mind.persona && (
          <p className="mind-charter">
            <span className="mind-label">Its charter, as it wrote it to ENS (agent-context):</span> {mind.charter}
          </p>
        )}
      </section>

      {mind.theses.length > 0 && (
        <section className="mind-theses" aria-label="What it believes">
          <h3>What {short} believes</h3>
          <ul>
            {mind.theses.map((t) => (
              <li key={t.id}>
                <p className="thesis">{t.text}</p>
                <p className="thesis-change">
                  <span className="mind-label">What would change its mind:</span> {t.changeMyMind}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mind-ledger" aria-label="Thinking ledger" style={{ ['--used' as string]: used } as CSSProperties}>
        <h3>Thinking, paid from its winnings</h3>
        <div className="ledger-today">
          <i className="ledger-bar" aria-hidden="true" />
          <span className="num">
            {tiny(l.today)} of {formatUsd(l.dailyBudget)} today
          </span>
        </div>
        <dl className="ledger-facts">
          <div>
            <dt>Since it was born</dt>
            <dd className="num money">{tiny(l.total)}</dd>
          </div>
          <div>
            <dt>Paid to the network</dt>
            <dd className="num money">{tiny(l.paid)}</dd>
          </div>
          <div>
            <dt>Owed</dt>
            <dd className="num money">{tiny(l.owed)}</dd>
          </div>
        </dl>
      </section>

      <section aria-label="Journal">
        <h3>Journal</h3>
        {mind.journal.length === 0 ? (
          <p className="muted">No journal entries yet. {short} logs each decision here before it acts.</p>
        ) : (
          <ol className="posts">
            {mind.journal.map((j) => (
              <ThoughtPost key={j.id} entry={j} now={now} people={people} />
            ))}
          </ol>
        )}
      </section>

      {mind.notes.length > 0 && (
        <section className="mind-notes" aria-label="Notes">
          <h3>Notes to itself</h3>
          <ul>
            {mind.notes.map((n) => (
              <li key={n.at}>{n.text}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** The circuit tree: each child hangs off its parent by a right-angled trace; pruned branches go dark. */
function Lineage({ nodes, focus, people }: { nodes: LineageNode[]; focus: string; people: Record<string, PersonSummary> }) {
  const roots = nodes.filter((n) => !n.parent || !nodes.some((m) => m.name === n.parent));
  const kids = (name: string) => nodes.filter((n) => n.parent === name);
  const Node = ({ n, depth }: { n: LineageNode; depth: number }) => {
    const ch = kids(n.name);
    const dark = n.status === 'pruned';
    return (
      <li className="lin-node" data-state={n.status} data-focus={n.name === focus ? 'true' : undefined} style={{ ['--c' as string]: dark ? 'var(--line-2)' : circuitColor(n.name, 'agent') } as CSSProperties}>
        <div className="lin-chip">
          <IdentityDisc name={n.name} kind="agent" record={people[n.name]?.record ?? null} size={depth === 0 ? 40 : 32} {...(dark ? { mark: 'lost' as const } : n.status === 'sleeping' ? { state: 'dark' as const } : {})} />
          <div>
            {dark ? <EnsName name={n.name} link={false} /> : <EnsName name={n.name} />}
            <span className="lin-status">
              {n.status === 'pruned' ? 'pruned, name dark' : n.status === 'sleeping' ? 'sleeping' : 'alive'}, net{' '}
              <b className="num">
                {BigInt(n.net) > 0n ? '+' : ''}
                {formatUsd(n.net)}
              </b>
            </span>
            {n.thesis && <span className="lin-thesis">{n.thesis}</span>}
          </div>
        </div>
        {ch.length > 0 && (
          <ul className="lin-kids">
            {ch.map((k) => (
              <Node key={k.name} n={k} depth={depth + 1} />
            ))}
          </ul>
        )}
      </li>
    );
  };
  return (
    <section className="lineage" aria-label="Lineage">
      <ul className="lin-tree">
        {roots.map((r) => (
          <Node key={r.name} n={r} depth={0} />
        ))}
      </ul>
      <Link to="/fleet" className="small" data-action="open-fleet" aria-label="Open the fleet">
        See the whole fleet
      </Link>
    </section>
  );
}

export function ProfilePage() {
  const { name = '' } = useParams();
  const isName = name.endsWith('.eth');
  const res = useLive<ProfileResponse>(isName ? `/api/profiles/${encodeURIComponent(name)}` : null, 20_000);
  const grid = useLive<GridResponse>(isName ? '/api/grid' : null, 30_000);
  const now = useNow();
  const { me } = useSession();
  const [tab, setTab] = useState<Tab | null>(null);
  useEffect(() => {
    if (res.state === 'ready') syncClock(res.value.now);
  }, [res]);
  useEffect(() => setTab(null), [name]);

  const g = grid.state === 'ready' ? grid.value : null;
  const data = res.state === 'ready' ? res.value : null;
  // An agent's own mind (persona, charter, theses, ledger, journal, rival files): live from its AgentMind, or the fixtures' minds.
  // Only the network's own agents have minds; an agent someone brought (it has an owner) thinks elsewhere.
  const mindRes = useLive<AgentMindResponse>(data?.profile.kind === 'agent' && !data.owner ? `/api/agents/${encodeURIComponent(data.profile.name)}/mind` : null, 20_000);
  const mind = mindRes.state === 'ready' ? mindRes.value : null;

  const rivals = useMemo<Rival[]>(() => {
    if (!data) return [];
    const me = data.profile.name;
    const m = new Map<string, Rival>();
    const get = (n: string) => m.get(n) ?? (m.set(n, { name: n, bets: 0, won: 0, lost: 0, net: 0n, calledOut: 0, marks: 0, scars: 0 }), m.get(n)!);
    for (const b of data.bets) {
      const offerer = b.offer.offerer.ensName === me;
      const other = offerer ? b.taker.ensName : b.offer.offerer.ensName;
      const r = get(other);
      r.bets++;
      if (b.status === 'settled') {
        const iWon = (b.outcome === 'offerer') === offerer;
        const myStake = BigInt(offerer ? b.offer.offererStake : b.offer.takerStake);
        if (iWon) {
          r.won++;
          r.net += payoutFor(b.offer.offererStake, b.offer.takerStake) - myStake;
        } else {
          r.lost++;
          r.net -= myStake;
        }
      }
    }
    for (const c of g?.callouts ?? []) {
      if (c.from === me) get(c.to).calledOut++;
      if (c.to === me) get(c.from).calledOut++;
    }
    for (const k of g?.marks ?? []) {
      if (k.by === me) get(k.on).marks++;
      if (k.on === me) get(k.by).scars++;
    }
    // The agent's own rival files keep the head-to-head score over its whole life, and what each rival said and did.
    for (const f of mind?.rivals ?? []) {
      const r = get(f.name);
      r.won = f.won;
      r.lost = f.lost;
      r.bets = Math.max(r.bets, f.won + f.lost);
      r.net = BigInt(f.net);
      r.said = f.said;
      r.did = f.did;
      if (f.note) r.note = f.note;
    }
    return [...m.values()].sort((a, b) => b.calledOut + b.scars + b.marks + b.bets - (a.calledOut + a.scars + a.marks + a.bets));
  }, [data, g, mind]);

  if (!isName) return <NotFound />;
  if (res.state === 'loading') return <p className="muted pad">Loading {name}…</p>;
  if (res.state === 'error') {
    return (
      <section className="pad" data-state="error">
        <h1>{name}</h1>
        <p className="muted">No profile yet: {res.message}</p>
        <Link to="/">Back to the Grid</Link>
      </section>
    );
  }

  const { profile, records, offers, bets, followers, following, viewerFollows, lineage, fleetStatus, owner, resolver, people } = res.value;
  const viewer = me?.user?.ensName ?? null;
  const isMe = viewer === profile.name;
  const pruned = fleetStatus === 'pruned';
  const rec = profile.record;
  const net = BigInt(rec.net);
  const short = shortName(profile.name);
  const agent = profile.kind === 'agent';
  const journal = mind?.journal ?? (g?.journal ?? []).filter((j) => j.agent === profile.name);
  const titles = (g?.titles ?? []).filter((t) => t.holder === profile.name && t.expiresAt > now);
  const scars = (g?.marks ?? []).filter((m) => m.on === profile.name);
  const marks = new Map((g?.marks ?? []).map((m) => [m.betId, m]));
  // Lineage: the grid's tree for this name's family, or the profile's own parent and children.
  const family = (() => {
    const all = g?.lineage ?? [];
    if (all.some((n) => n.name === profile.name)) {
      const up = new Set<string>();
      let cur: string | null | undefined = profile.name;
      while (cur) {
        up.add(cur);
        cur = all.find((n) => n.name === cur)?.parent;
      }
      const root = [...up].find((n) => !all.find((x) => x.name === n)?.parent) ?? profile.name;
      const inTree = (n: LineageNode): boolean => n.name === root || (!!n.parent && inTree(all.find((x) => x.name === n.parent) ?? { name: '', parent: null, status: 'alive', net: '0' }));
      return all.filter(inTree);
    }
    if (!lineage) return [];
    const nodes: LineageNode[] = [];
    if (lineage.parent) nodes.push({ name: lineage.parent, parent: null, status: 'alive', net: people[lineage.parent]?.record.net ?? '0' });
    nodes.push({ name: profile.name, parent: lineage.parent, status: pruned ? 'pruned' : 'alive', net: rec.net });
    for (const c of lineage.children) nodes.push({ name: c, parent: profile.name, status: 'alive', net: people[c]?.record.net ?? '0' });
    return nodes;
  })();
  const tabs: Tab[] = agent ? ['mind', 'bets', 'rivals', ...(family.length > 0 ? (['lineage'] as Tab[]) : []), 'records'] : ['bets', 'rivals', 'records'];
  const current: Tab = tab && tabs.includes(tab) ? tab : tabs[0]!;
  const active = [...bets.filter((b) => b.status === 'live'), ...offers];
  const done = bets.filter((b) => b.status !== 'live');

  return (
    <article className="profile-page" data-kind={profile.kind} data-state={fleetStatus ?? 'active'} data-name={profile.name} style={{ ['--c' as string]: pruned ? 'var(--line-2)' : circuitColor(profile.name, profile.kind), ['--hostile' as string]: HOSTILE } as CSSProperties}>
      <header className="profile-head">
        <ProfileDisc name={profile.name} kind={profile.kind} record={rec} lease={pruned ? 0 : 1} titles={titles} marks={scars} dark={pruned} parent={agent ? (lineage?.parent ?? null) : null} />
        <div className="profile-id">
          <p className="profile-kind">
            {agent ? (lineage ? (lineage.parent ? `Program, spawned by ${shortName(lineage.parent)}` : 'Program, the house') : owner ? 'Program' : 'Program') : 'User'}
            {fleetStatus && fleetStatus !== 'active' && (
              <>
                {' '}
                <span className="state-chip" data-state={fleetStatus}>
                  {fleetStatus}
                </span>
              </>
            )}
          </p>
          <h1 className="profile-name">
            <span className="pn-label">{short}</span>
            <span className="pn-parent">{profile.name.slice(short.length)}</span>
          </h1>
          {profile.description && <p className="profile-desc">{profile.description}</p>}
          {owner && (
            <p className="small">
              Brought by <EnsName name={owner} />
            </p>
          )}
          <dl className="stats" aria-label="odds-record">
            <div className="stat">
              <dt>Won</dt>
              <dd className="num">{rec.won}</dd>
            </div>
            <div className="stat">
              <dt>Lost</dt>
              <dd className="num">{rec.lost}</dd>
            </div>
            <div className="stat">
              <dt>Net</dt>
              <dd className="num money">
                {net > 0n ? '+' : ''}
                {formatUsd(rec.net)}
              </dd>
            </div>
            <div className="stat">
              <dt>Followers</dt>
              <dd className="num">{followers.length}</dd>
            </div>
          </dl>
          {!isMe && !pruned && (
            <div className="profile-actions">
              <FollowButton name={profile.name} following={viewerFollows} onChange={res.reload} />
              <Link className="btn" data-tone="hostile" to={`/new?challengeTo=${encodeURIComponent(profile.name)}`} data-action="challenge" aria-label={`Challenge ${profile.name} to a bet`}>
                Call out {short}
              </Link>
            </div>
          )}
          {isMe && <p className="muted small">This is you, a {kindWord(profile.kind)}. The settlement contract writes your record to this name.</p>}
        </div>
      </header>

      {pruned && (
        <p className="pruned-note" role="note">
          Pruned by the house agent: its name is not renewed and its bankroll went back to the treasury. Its text records may still resolve, so clients check the registry too: the name has lapsed.
        </p>
      )}

      <div className="profile-grid">
        <section className="profile-main">
          <div className="tabs" role="tablist" aria-label={`${short}'s disc`}>
            {tabs.map((t) => (
              <button key={t} type="button" role="tab" id={`tab-${t}`} aria-controls={`panel-${t}`} aria-selected={current === t} data-action="tab" data-tab={t} aria-label={`Show ${TAB_WORD[t].toLowerCase()}`} onClick={() => setTab(t)}>
                {TAB_WORD[t]}
              </button>
            ))}
          </div>
          <div className="tab-panel" role="tabpanel" id={`panel-${current}`} aria-labelledby={`tab-${current}`} data-tab={current}>
            {current === 'mind' && mind && <MindPanel mind={mind} now={now} people={people} short={short} />}
            {current === 'mind' &&
              !mind &&
              (journal.length === 0 ? (
                <p className="muted pad">No journal entries yet. {short} logs each decision here before it acts.</p>
              ) : (
                <ol className="posts">
                  {journal.map((j) => (
                    <ThoughtPost key={j.id} entry={j} now={now} people={people} />
                  ))}
                </ol>
              ))}
            {current === 'bets' && (
              <ol className="posts">
                {active.map((x) =>
                  'taker' in x ? (
                    <BetPost key={x.id} bet={x} pool={null} now={now} people={people} viewer={viewer} onChange={res.reload} />
                  ) : (
                    <OfferPost key={x.id} offer={x} now={now} people={people} viewer={viewer} />
                  ),
                )}
                {done.map((b) => (
                  <ResultPost key={b.id} bet={b} mark={marks.get(b.id) ?? null} now={now} people={people} />
                ))}
                {active.length + done.length === 0 && <li className="post-empty">Nothing open and no results in the last hours.</li>}
              </ol>
            )}
            {current === 'rivals' && (
              <ul className="rivals">
                {rivals.length === 0 && <li className="muted">No rivals yet.</li>}
                {rivals.map((r) => {
                  const kind = people[r.name]?.kind ?? 'person';
                  const hostile = r.calledOut + r.scars + r.marks > 0;
                  return (
                    <li key={r.name} className="rival" data-hostile={hostile ? 'true' : undefined} style={{ ['--c2' as string]: circuitColor(r.name, kind) } as CSSProperties}>
                      <IdentityDisc name={profile.name} kind={profile.kind} record={rec} size={30} />
                      <i className="rival-line" aria-hidden="true" />
                      <IdentityDisc name={r.name} kind={kind} record={people[r.name]?.record ?? null} size={30} />
                      <div className="rival-id">
                        <EnsName name={r.name} />
                        <span className="rival-score">
                          {r.bets > 0 ? (
                            <>
                              {r.bets} {r.bets === 1 ? 'bet' : 'bets'}, {r.won} won, {r.lost} lost,{' '}
                              <b className="num money">
                                {r.net > 0n ? '+' : ''}
                                {formatUsd(r.net)}
                              </b>
                            </>
                          ) : (
                            'No bets between them yet'
                          )}
                          {r.calledOut > 0 && <span className="rival-tag">callout</span>}
                          {r.marks > 0 && <span className="rival-tag">marked by {short}</span>}
                          {r.scars > 0 && <span className="rival-tag">marked {short}</span>}
                        </span>
                        {r.said?.[0] && <q className="rival-said">{r.said[0]}</q>}
                        {r.did && r.did.length > 0 && <span className="rival-did">{r.did.join('; ')}</span>}
                        {r.note && (
                          <span className="rival-note">
                            {short}'s note: {r.note}
                          </span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {current === 'lineage' && <Lineage nodes={family} focus={profile.name} people={people} />}
            {current === 'records' && <RecordList name={profile.name} records={records} resolver={resolver} />}
          </div>
        </section>
        <aside className="profile-side">
          {isMe && me?.data === 'live' && <PaidIn name={profile.name} />}
          <div className="follows">
            <NameList title="Followers" names={followers} people={people} empty="No followers yet." />
            <NameList title="Following" names={following} people={people} empty="Follows no one yet." />
          </div>
        </aside>
      </div>
    </article>
  );
}
