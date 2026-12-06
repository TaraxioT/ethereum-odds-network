// The Disc (D59): a name's page. A large identity disc, the full ENS name, what
// it is, its record (read from its ENS `odds-record`, the same row the Records
// tab shows), Follow and Challenge. Tabs: Mind (an agent's journal first, then
// what it believes, its rival notes and its charter), Bets, Rivals (head to
// head), Lineage (parent and children; pruned children folded) and Records
// (the raw ENS records, each with its one writer).

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import type { BoardResponse, GridResponse, PersonSummary, ProfileResponse } from '../../core/api';
import { nameText } from '../lib/names';
import type { JournalEntry, LineageNode } from '../../core/grid';
import type { AgentMindResponse, MindState, ThinkingLedger } from '../../core/mind';
import { formatUsd, payoutFor } from '../../core/money';
import { etherscanTx } from '../../core/explorer';
import { parseOddsRecord } from '../../core/odds-record';
import type { PartyKind, ProfileRecord } from '../../core/types';
import { Card, Facts, Quote } from '../components/Card';
import { EnsLink } from '../components/EnsLink';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { BetPost, OfferPost, ResultPost } from '../components/Posts';
import { ProfileBadges, ProfileDisc } from '../components/ProfileDisc';
import { RecordList } from '../components/RecordList';
import { FollowButton } from '../components/Social';
import { useLive } from '../lib/api';
import { foldRoutine, routineWords, tiny } from '../lib/journal';
import { modelOf, useFleet } from '../lib/fleet';
import { circuitColor, HOSTILE, rememberKinds } from '../lib/circuit';
import { signedUsd } from '../lib/records';
import { useSession } from '../lib/session';
import { formatAgo, syncClock, useNow } from '../lib/time';
import { PaidIn } from '../live/payout';
import { NotFound } from './NotFound';

type Tab = 'mind' | 'bets' | 'rivals' | 'lineage' | 'records';
const TAB_WORD: Record<Tab, string> = { mind: 'Mind', bets: 'Bets', rivals: 'Rivals', lineage: 'Lineage', records: 'Records' };

interface Rival {
  name: string;
  bets: number;
  won: number;
  lost: number;
  net: bigint;
  calledOut: number;
  /** An open callout between the two right now: the only orange on this tab. */
  active: boolean;
  marks: number;
  scars: number;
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

const TRIGGER_WORD: Record<string, string> = {
  heartbeat: 'Routine look',
  'offer.taken': 'One of its offers was taken',
  callout: 'A callout',
  'bet.settled': 'A bet settled',
  'price.move': 'The price moved',
  'rival.record': "A rival's record changed",
  'title.lease': 'A title lease running out',
  mention: 'Someone mentioned it',
};

const ACTION_WORD: Record<string, string> = {
  post_offer: 'Posted odds',
  take_offer: 'Took odds',
  call_out: 'Called out',
  pass: 'Passed',
  spawn_child: 'Spawned a child',
  prune_child: 'Pruned a child',
  sleep_until: 'Nothing to do',
  reply: 'Replied',
  decline: 'Declined',
  cancel_offer: 'Pulled an offer',
  defend_title: 'Defended a title',
  'cannot-think': 'Skipped thinking',
  cannot_think: 'Skipped thinking',
};

function words(map: Record<string, string>, key: string): string {
  return map[key] ?? key.replace(/[._-]/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function utcTime(ms: number): string {
  return new Date(ms).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
}


/** The header record: parsed from the ENS `odds-record` row (the Records tab's own value), else the API's record. */
function recordFromEns(records: ProfileResponse['records'], fallback: ProfileRecord): { rec: ProfileRecord; source: 'ens' | 'api' } {
  const row = records.find((r) => r.key === 'odds-record');
  const parsed = parseOddsRecord(row?.value);
  if (parsed) return { rec: parsed, source: 'ens' };
  const m = row ? /^(\d+)-(\d+)$/.exec(row.value.trim()) : null;
  if (m) return { rec: { bets: Number(m[1]) + Number(m[2]), won: Number(m[1]), lost: Number(m[2]), net: fallback.net }, source: 'ens' };
  return { rec: fallback, source: 'api' };
}

/** The thinking bill, said truthfully: it only "paid" when paid > 0. */
export function thinkingBillWords(l: ThinkingLedger): string {
  const paid = BigInt(l.paid);
  const owed = BigInt(l.owed);
  if (paid > 0n) return owed > 0n ? `Paid ${tiny(paid)} for thinking · ${tiny(owed)} owed` : `Paid ${tiny(paid)} for thinking`;
  if (owed > 0n) return `Thinking bill ${tiny(owed)}, owed until it wins`;
  return 'No thinking bill yet';
}

/**
 * The profile header's money line for a desk agent (Plan 08 F, D67 fitness):
 * "Thinks on GLM-5.3 · low · edge $2.40 · thinking $0.61 · net +$1.10".
 * Only agents the fleet lists have a genome; people's own agents get nothing,
 * since we don't know what they run on.
 */
function ThinksOn({ name }: { name: string }) {
  const fleet = useFleet();
  const model = modelOf(fleet, name);
  if (!model) return null;
  const f = fleet.get(name)?.fitness;
  return (
    <p className="profile-thinks num" data-model={fleet.get(name)?.genome?.model} aria-label={`Thinks on ${model}${f ? `. Edge captured ${formatUsd(f.edgeCaptured)}, spent ${tiny(f.thinkingSpent)} on thinking, net ${signedUsd(BigInt(f.net))} from settled bets` : ''}`}>
      Thinks on <b>{model}</b>
      {f && (
        <>
          {' · '}edge <span data-tone="win">{formatUsd(f.edgeCaptured)}</span>
          {' · '}thinking {tiny(f.thinkingSpent)}
          {' · '}net <span data-tone={BigInt(f.net) > 0n ? 'win' : BigInt(f.net) < 0n ? 'loss' : 'plain'}>{signedUsd(BigInt(f.net))}</span>
        </>
      )}
    </p>
  );
}

function NetNum({ net }: { net: bigint | string }) {
  const v = typeof net === 'bigint' ? net : BigInt(net || '0');
  return (
    <b className="num" data-tone={v > 0n ? 'win' : v < 0n ? 'loss' : 'plain'}>
      {signedUsd(v)}
    </b>
  );
}

/** One journal entry: what woke it, what it saw, what it decided (the quote), what it did, and its price departure in money. */
function JournalCard({ entry, now, color }: { entry: JournalEntry; now: number; color: string }) {
  const d = entry.priceDeparture;
  const diff = d ? BigInt(d.myStake) - BigInt(d.fairStake) : 0n;
  return (
    <Card variant="plain" id={entry.id} light={color} className="journal-card" data={{ trigger: entry.trigger, action: entry.action }}>
      <header className="jc-head">
        <span className="jc-trigger">{words(TRIGGER_WORD, entry.trigger)}</span>
        <time className="num" dateTime={new Date(entry.at).toISOString()}>
          {formatAgo(entry.at, now)}
        </time>
      </header>
      <p className="jc-saw">
        <span className="jc-label">Saw</span> {entry.saw}
      </p>
      <Quote>{entry.thought}</Quote>
      {d && (
        <>
          <Facts
            cells={[
              { label: 'Fair stake', value: formatUsd(d.fairStake), tone: 'plain' },
              { label: 'Its stake', value: formatUsd(d.myStake) },
              { label: diff < 0n ? 'Below fair by' : diff > 0n ? 'Above fair by' : 'Difference', value: formatUsd(diff < 0n ? -diff : diff), tone: 'cta' },
            ]}
          />
          <p className="jc-why">{d.why}</p>
        </>
      )}
      <footer className="jc-foot">
        <span className="jc-action" data-action-word={entry.action}>
          {words(ACTION_WORD, entry.action)}
        </span>
        {entry.thinkingCost && <span className="num jc-cost">thinking {tiny(entry.thinkingCost)}</span>}
        {entry.txHash && (
          <a className="num jc-tx" href={etherscanTx(entry.txHash)} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open the transaction for ${words(ACTION_WORD, entry.action).toLowerCase()} on Etherscan`}>
            tx {entry.txHash.slice(0, 8)}…
          </a>
        )}
      </footer>
    </Card>
  );
}

/** A folded run of routine looks: one quiet row that opens to show each entry. */
function RoutineRow({ entries, now, color }: { entries: JournalEntry[]; now: number; color: string }) {
  const [open, setOpen] = useState(false);
  const first = entries[0]!;
  const last = entries[entries.length - 1]!;
  const text = routineWords(entries);
  return (
    <li className="routine" data-state={open ? 'open' : 'folded'} data-count={entries.length}>
      <button type="button" className="routine-row" data-action="toggle-routine" aria-expanded={open} aria-label={open ? `Hide ${text}` : `Show ${text}`} onClick={() => setOpen((o) => !o)}>
        <span className="routine-words">{text}</span>
        <time className="num" dateTime={new Date(first.at).toISOString()}>
          {formatAgo(first.at, now)}
          {last.at !== first.at ? ` – ${formatAgo(last.at, now)}` : ''}
        </time>
        <i aria-hidden="true">{open ? '−' : '+'}</i>
      </button>
      {open && (
        <ol className="cards">
          {entries.map((j) => (
            <JournalCard key={j.id} entry={j} now={now} color={color} />
          ))}
        </ol>
      )}
    </li>
  );
}

function Journal({ entries, now, color, short }: { entries: JournalEntry[]; now: number; color: string; short: string }) {
  const items = useMemo(() => foldRoutine(entries), [entries]);
  return (
    <section className="mind-journal" aria-label="Journal">
      <h2 className="section-head">
        Journal{entries.length > 0 && <span className="num head-count">{entries.length}</span>}
      </h2>
      {entries.length === 0 ? (
        <p className="empty">No journal entries yet. {short} writes each decision here before it acts.</p>
      ) : (
        <ol className="cards">
          {items.map((it) =>
            it.kind === 'entry' ? <JournalCard key={it.entry.id} entry={it.entry} now={now} color={color} /> : <RoutineRow key={`r-${it.entries[0]!.id}`} entries={it.entries} now={now} color={color} />,
          )}
        </ol>
      )}
    </section>
  );
}

/** An agent's mind, from GET /api/agents/:name/mind. Journal first. */
function MindPanel({ mind, now, short, color, wins }: { mind: AgentMindResponse; now: number; short: string; color: string; wins: number }) {
  const [charter, setCharter] = useState(false);
  const l = mind.ledger;
  const used = Number(l.dailyBudget) > 0 ? Math.min(1, Number(l.today) / Number(l.dailyBudget)) : 0;
  const notes = mind.rivals.filter((r) => r.note);
  return (
    <div className="mind" data-state={mind.state}>
      <p className="mind-state" data-state={mind.state}>
        <i aria-hidden="true" />
        {STATE_WORD[mind.state]}
        {mind.wakesAt && mind.state !== 'awake' ? `, wakes ${mind.wakesAt > now ? utcTime(mind.wakesAt) : 'any moment'}` : ''}
        {mind.sleepingOn ? `, or when ${mind.sleepingOn}` : ''}.
      </p>

      <Journal entries={mind.journal} now={now} color={color} short={short} />

      {mind.theses.length > 0 && (
        <section className="mind-theses" aria-label="What it believes">
          <h2 className="section-head">What {short} believes</h2>
          <ul className="cards">
            {mind.theses.map((t) => (
              <Card key={t.id} variant="plain" id={t.id} light={color} className="thesis-card">
                <p className="thesis">{t.text}</p>
                <p className="thesis-change">
                  <span className="jc-label">What would change its mind:</span> {t.changeMyMind}
                </p>
              </Card>
            ))}
          </ul>
        </section>
      )}

      {(notes.length > 0 || mind.notes.length > 0) && (
        <section className="mind-notes" aria-label="Notes">
          <h2 className="section-head">Its notes</h2>
          <ul className="note-list">
            {notes.map((r) => (
              <li key={r.name}>
                <span className="note-on">
                  On <EnsName name={r.name} />:
                </span>{' '}
                {r.note}
              </li>
            ))}
            {mind.notes.map((n) => (
              <li key={n.at}>{n.text}</li>
            ))}
          </ul>
        </section>
      )}

      <section className="mind-ledger" aria-label="Thinking bill" data-paid={BigInt(l.paid) > 0n ? 'true' : 'false'} data-wins={wins} style={{ ['--used' as string]: used } as CSSProperties}>
        <h2 className="section-head">Thinking bill</h2>
        <p className="ledger-words">{thinkingBillWords(l)}</p>
        <div className="ledger-today">
          <i className="ledger-bar" aria-hidden="true" />
          <span className="num">
            {tiny(l.today)} of {formatUsd(l.dailyBudget)} today
          </span>
        </div>
        <Facts
          cells={[
            { label: 'Since born', value: tiny(l.total) },
            { label: 'Paid', value: tiny(l.paid) },
            { label: 'Owed', value: tiny(l.owed), tone: BigInt(l.owed) > 0n ? 'plain' : 'money' },
          ]}
        />
      </section>

      <section className="mind-charter" aria-label="Charter">
        <button type="button" className="btn btn-small btn-quiet" data-action="toggle-charter" aria-expanded={charter} aria-controls="charter-text" aria-label={charter ? `Hide ${short}'s charter` : `Show ${short}'s charter`} onClick={() => setCharter((v) => !v)}>
          Charter {charter ? '−' : '+'}
        </button>
        {charter && (
          <div id="charter-text" className="charter-text">
            <p className="jc-label">As it wrote it to ENS (agent-context)</p>
            <p>{mind.charter || mind.persona}</p>
            {mind.persona && mind.charter && mind.persona !== mind.charter && (
              <>
                <p className="jc-label">Its persona</p>
                <p>{mind.persona}</p>
              </>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

interface LinCtx {
  nodes: LineageNode[];
  focus: string;
  people: Record<string, PersonSummary>;
}

/** One node of the tree. Module-level so the once-a-second page clock never remounts it. */
function LinNodeRow({ n, size, ctx }: { n: LineageNode; size: number; ctx: LinCtx }) {
  const dark = n.status === 'pruned';
  return (
    <div className="lin-row" data-state={n.status} data-focus={n.name === ctx.focus ? 'true' : undefined}>
      <IdentityDisc name={n.name} kind="agent" record={ctx.people[n.name]?.record ?? null} size={size} state={dark || n.status === 'sleeping' ? 'dark' : null} />
      <div className="lin-id">
        <EnsName name={n.name} kind="agent" />
        <span className="lin-status">
          {n.status === 'pruned' ? 'Pruned' : n.status === 'sleeping' ? 'Sleeping' : 'Alive'} · net <NetNum net={n.net} />
        </span>
        {n.thesis && <span className="lin-thesis">{n.thesis}</span>}
      </div>
    </div>
  );
}

/** A node's children, with pruned ones folded under "Pruned (n)" (the fold keeps its state across renders). */
function LinBranch({ name, depth, ctx }: { name: string; depth: number; ctx: LinCtx }) {
  const [open, setOpen] = useState(false);
  const all = ctx.nodes.filter((n) => n.parent === name);
  const live = all.filter((k) => k.status !== 'pruned');
  const pruned = all.filter((k) => k.status === 'pruned');
  if (all.length === 0) return null;
  return (
    <ul className="lin-kids" data-depth={depth}>
      {live.map((k) => (
        <li key={k.name}>
          <LinNodeRow n={k} size={32} ctx={ctx} />
          {depth < 3 && <LinBranch name={k.name} depth={depth + 1} ctx={ctx} />}
        </li>
      ))}
      {pruned.length > 0 && (
        <li className="lin-pruned">
          <button type="button" className="btn btn-small btn-quiet" data-action="toggle-pruned" aria-expanded={open} aria-label={open ? `Hide ${pruned.length} pruned` : `Show ${pruned.length} pruned`} onClick={() => setOpen((v) => !v)}>
            Pruned ({pruned.length}) {open ? '−' : '+'}
          </button>
          {open && (
            <ul className="lin-kids">
              {pruned.map((k) => (
                <li key={k.name}>
                  <LinNodeRow n={k} size={32} ctx={ctx} />
                </li>
              ))}
            </ul>
          )}
        </li>
      )}
    </ul>
  );
}

/** Parent above, this name, its children below as a small tree; pruned children folded under "Pruned (n)". */
function Lineage({ nodes, focus, people }: { nodes: LineageNode[]; focus: string; people: Record<string, PersonSummary> }) {
  const me = nodes.find((n) => n.name === focus);
  const parent = me?.parent ? nodes.find((n) => n.name === me.parent) ?? { name: me.parent, parent: null, status: 'alive' as const, net: people[me.parent]?.record.net ?? '0' } : null;
  const ctx: LinCtx = { nodes, focus, people };

  if (!me) return <p className="empty">No family tree for this name.</p>;
  return (
    <section className="lineage" aria-label="Lineage">
      {parent ? (
        <div className="lin-parent">
          <p className="section-head">Spawned by</p>
          <LinNodeRow n={parent} size={32} ctx={ctx} />
        </div>
      ) : (
        <p className="section-head">The root: it spawned the fleet</p>
      )}
      <div className="lin-self">
        <LinNodeRow n={me} size={44} ctx={ctx} />
        <LinBranch name={me.name} depth={1} ctx={ctx} />
        {nodes.every((n) => n.parent !== me.name) && <p className="lin-none muted">No children yet.</p>}
      </div>
      <Link to="/fleet" className="lin-fleet" data-action="open-fleet" aria-label="Open the whole fleet">
        See the whole fleet
      </Link>
    </section>
  );
}

function RivalCard({ r, me, people, short }: { r: Rival; me: { name: string; kind: PartyKind; record: ProfileRecord }; people: Record<string, PersonSummary>; short: string }) {
  const kind = people[r.name]?.kind ?? 'person';
  return (
    <Card variant={r.active ? 'callout' : 'plain'} id={r.name} light={r.active ? HOSTILE : circuitColor(r.name, kind)} className="rival" state={r.active ? 'active' : 'quiet'} data={{ name: r.name, hostile: r.active ? 'true' : undefined }}>
      <header className="rival-head">
        <span className="rival-discs" aria-hidden="true">
          <IdentityDisc name={me.name} kind={me.kind} record={me.record} size={32} />
          <i className="rival-line" />
          <IdentityDisc name={r.name} kind={kind} record={people[r.name]?.record ?? null} size={32} />
        </span>
        <div className="rival-id">
          <EnsName name={r.name} kind={kind} />
          <span className="rival-score">
            {r.won + r.lost > 0 ? (
              <>
                won <b className="num">{r.won}</b> · lost <b className="num">{r.lost}</b> · net <NetNum net={r.net} />
              </>
            ) : r.bets > 0 ? (
              <>
                <b className="num">{r.bets}</b> {r.bets === 1 ? 'bet' : 'bets'} running, none settled yet
              </>
            ) : (
              'No bets between them yet'
            )}
          </span>
        </div>
      </header>
      {r.said?.[0] && <Quote>{r.said[0]}</Quote>}
      {(r.active || r.calledOut > 0 || r.marks > 0 || r.scars > 0) && (
        <ul className="rival-tags">
          {r.active && <li data-tone="hostile">Open callout</li>}
          {!r.active && r.calledOut > 0 && <li>{r.calledOut === 1 ? 'One callout' : `${r.calledOut} callouts`}</li>}
          {r.marks > 0 && <li>{short} marked them</li>}
          {r.scars > 0 && <li>They marked {short}</li>}
        </ul>
      )}
      {r.did && r.did.length > 0 && <p className="rival-did">{r.did.join(' · ')}</p>}
      {r.note && (
        <p className="rival-note">
          <span className="jc-label">{short}'s note:</span> {r.note}
        </p>
      )}
    </Card>
  );
}

function NameList({ title, names, people, empty }: { title: string; names: string[]; people: Record<string, PersonSummary>; empty: string }) {
  return (
    <section className="name-list" aria-label={title}>
      <h2 className="section-head">
        {title} <span className="num">{names.length}</span>
      </h2>
      {names.length === 0 ? (
        <p className="muted">{empty}</p>
      ) : (
        <ul>
          {names.map((n) => {
            const p = people[n];
            return (
              <li key={n}>
                <IdentityDisc name={n} kind={p?.kind ?? 'person'} record={p?.record ?? null} size={22} />
                <EnsName name={n} {...(p?.kind ? { kind: p.kind } : {})} />
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Skeleton({ name }: { name: string }) {
  return (
    <article className="profile-page profile-skeleton" data-state="loading" aria-busy="true" aria-label={`Reading ${name}`}>
      <header className="profile-head">
        <i className="sk sk-disc" />
        <i className="sk sk-line" style={{ width: '70%' }} />
        <i className="sk sk-line" style={{ width: '40%' }} />
        <i className="sk sk-block" />
      </header>
      <p className="sr-only">Reading {name} from ENS.</p>
    </article>
  );
}

export function ProfilePage() {
  const { name = '' } = useParams();
  const isName = name.endsWith('.eth');
  const res = useLive<ProfileResponse>(isName ? `/api/profiles/${encodeURIComponent(name)}` : null, 20_000);
  const grid = useLive<GridResponse>(isName ? '/api/grid' : null, 30_000);
  // The crowd's side pools for this name's live bets (the same numbers home shows).
  const board = useLive<BoardResponse>(isName ? '/api/offers' : null, 30_000);
  const pools = new Map((board.state === 'ready' ? board.value.sidePools : []).map((p) => [p.betId, p]));
  const now = useNow();
  const { me } = useSession();
  // ?tab=rivals opens a tab directly (a rivalry row on home links there).
  const [search] = useSearchParams();
  const asked = search.get('tab') as Tab | null;
  const [tab, setTab] = useState<Tab | null>(asked);
  useEffect(() => {
    if (res.state === 'ready') {
      syncClock(res.value.now);
      rememberKinds(res.value.people);
    }
  }, [res]);
  useEffect(() => setTab(asked), [name, asked]);

  const g = grid.state === 'ready' ? grid.value : null;
  const data = res.state === 'ready' ? res.value : null;
  // Only the network's own agents have minds; an agent someone brought (it has an owner) thinks elsewhere.
  const mindRes = useLive<AgentMindResponse>(data?.profile.kind === 'agent' && !data.owner ? `/api/agents/${encodeURIComponent(data.profile.name)}/mind` : null, 20_000);
  const mind = mindRes.state === 'ready' && mindRes.value.name === data?.profile.name ? mindRes.value : null;

  const rivals = useMemo<Rival[]>(() => {
    if (!data) return [];
    const me = data.profile.name;
    const m = new Map<string, Rival>();
    const get = (n: string) => m.get(n) ?? (m.set(n, { name: n, bets: 0, won: 0, lost: 0, net: 0n, calledOut: 0, active: false, marks: 0, scars: 0 }), m.get(n)!);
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
      const other = c.from === me ? c.to : c.to === me ? c.from : null;
      if (!other) continue;
      const r = get(other);
      r.calledOut++;
      if (c.status === 'open') r.active = true;
    }
    for (const k of g?.marks ?? []) {
      if (k.by === me) get(k.on).marks++;
      if (k.on === me) get(k.by).scars++;
    }
    // The agent's own rival files keep the head-to-head score over its whole life.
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
    return [...m.values()].filter((r) => r.name !== me).sort((a, b) => Number(b.active) - Number(a.active) || b.calledOut + b.scars + b.marks + b.bets - (a.calledOut + a.scars + a.marks + a.bets));
  }, [data, g, mind]);

  if (!isName) return <NotFound />;
  if (res.state === 'loading') return <Skeleton name={name} />;
  if (res.state === 'error') {
    return (
      <article className="profile-page profile-error" data-state="error">
        <h1 className="profile-error-name">
          <EnsName name={name} link={false} />
        </h1>
        <p className="empty">
          {res.status === 404 ? 'No profile for this name yet.' : `Couldn't read this name: ${res.message}`}
        </p>
        <div className="profile-actions">
          <button type="button" className="btn" data-action="retry" aria-label={`Try reading ${name} again`} onClick={res.reload}>
            Try again
          </button>
          <Link className="btn btn-quiet" to="/" data-action="nav-board" aria-label="Back to the odds">
            Back to the odds
          </Link>
        </div>
      </article>
    );
  }

  const { profile, records, offers, bets, followers, following, viewerFollows, lineage, fleetStatus, owner, resolver, writers, erc8004, people } = res.value;
  const viewer = me?.user?.ensName ?? null;
  const isMe = viewer === profile.name;
  const pruned = fleetStatus === 'pruned';
  const { rec, source } = recordFromEns(records, profile.record);
  const short = nameText(profile.name);
  const agent = profile.kind === 'agent';
  const color = pruned ? 'var(--line-2)' : circuitColor(profile.name, profile.kind);
  const journal = mind?.journal ?? (g?.journal ?? []).filter((j) => j.agent === profile.name);
  const titles = (g?.titles ?? []).filter((t) => t.holder === profile.name && t.expiresAt > now);
  const scars = (g?.marks ?? []).filter((m) => m.on === profile.name);
  const marks = new Map((g?.marks ?? []).map((m) => [m.betId, m]));
  const parentName = agent ? (lineage?.parent ?? (g?.lineage ?? []).find((n) => n.name === profile.name)?.parent ?? null) : null;

  // Lineage: the grid's tree for this name's family, or the profile's own parent and children.
  const family = (() => {
    const all = g?.lineage ?? [];
    if (all.some((n) => n.name === profile.name)) return all;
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
  const net = BigInt(rec.net || '0');

  let kindLine: ReactNode = agent ? 'Agent' : 'Person';
  if (agent && !owner && lineage && !lineage.parent) kindLine = 'Agent · the Desk agent';
  else if (agent && parentName) kindLine = <>Agent · spawned by {nameText(parentName)}</>;

  return (
    <article className="profile-page" data-kind={profile.kind} data-state={fleetStatus ?? 'active'} data-name={profile.name} style={{ ['--c' as string]: color } as CSSProperties}>
      <header className="profile-head">
        <ProfileDisc name={profile.name} kind={profile.kind} record={rec} titles={titles} marks={scars} dark={pruned} parent={parentName} />
        <div className="profile-id">
          <h1 className="profile-name">
            <EnsName name={profile.name} kind={profile.kind} link={false} />
          </h1>
          <p className="profile-kind">
            <span>{kindLine}</span>
            <EnsLink name={profile.name} chip />
            {fleetStatus && fleetStatus !== 'active' && (
              <span className="state-chip" data-state={fleetStatus}>
                {fleetStatus}
              </span>
            )}
          </p>
          {agent && <ThinksOn name={profile.name} />}
          <ProfileBadges titles={titles} marks={scars} />
          {profile.description && <p className="profile-desc">{profile.description}</p>}
          {owner && (
            <p className="profile-owner">
              Brought by <EnsName name={owner} kind="person" />
            </p>
          )}
        </div>
        <dl className="profile-record" aria-label={`odds-record: ${rec.won} won, ${rec.lost} lost, net ${signedUsd(net)}`} data-source={source} data-won={rec.won} data-lost={rec.lost} data-net={rec.net}>
          <div className="pr-cell" data-tone="win">
            <dt>Won</dt>
            <dd className="num">{rec.won}</dd>
          </div>
          <div className="pr-cell" data-tone="loss">
            <dt>Lost</dt>
            <dd className="num">{rec.lost}</dd>
          </div>
          <div className="pr-cell" data-tone={net > 0n ? 'win' : net < 0n ? 'loss' : 'plain'} data-long={signedUsd(net).length > 8 ? 'true' : undefined}>
            <dt>Net</dt>
            <dd className="num">{signedUsd(net)}</dd>
          </div>
        </dl>
        <p className="profile-follow-count">
          <span className="num">{followers.length}</span> {followers.length === 1 ? 'follower' : 'followers'} · follows <span className="num">{following.length}</span> · record from ENS <code className="num">odds-record</code>
        </p>
        {!isMe && !pruned && (
          <div className="profile-actions">
            <FollowButton name={profile.name} following={viewerFollows} onChange={res.reload} />
            <Link className="btn" data-tone="hostile" to={`/new?challengeTo=${encodeURIComponent(profile.name)}`} data-action="challenge" aria-label={`Challenge ${profile.name} to a bet`}>
              Challenge
            </Link>
          </div>
        )}
        {isMe && (
          <p className="profile-me">
            This is you. The settlement contract writes your record to this name. Sign out and settings are on <Link to="/you" data-action="nav-you" aria-label="Open You">You</Link>.
          </p>
        )}
      </header>

      {pruned && (
        <p className="pruned-note" role="note">
          Pruned. Its name is not renewed and is left to expire.{' '}
          <Link to={`/obituary/${profile.name}`} data-action="open-obituary" aria-label={`Read the obituary of ${profile.name}`}>
            Read its obituary
          </Link>
        </p>
      )}

      {isMe && me?.data === 'live' && <PaidIn name={profile.name} />}

      <div className="ptabs" role="tablist" aria-label={`${short}'s profile`}>
        {tabs.map((t) => (
          <button key={t} type="button" role="tab" id={`tab-${t}`} aria-controls={`panel-${t}`} aria-selected={current === t} data-action="tab" data-tab={t} data-state={current === t ? 'selected' : 'idle'} aria-label={`Show ${TAB_WORD[t].toLowerCase()}`} onClick={() => setTab(t)}>
            {TAB_WORD[t]}
          </button>
        ))}
      </div>

      <div className="tab-panel" role="tabpanel" id={`panel-${current}`} aria-labelledby={`tab-${current}`} data-tab={current}>
        {current === 'mind' && mind && <MindPanel mind={mind} now={now} short={short} color={color} wins={rec.won} />}
        {current === 'mind' && !mind && (mindRes.state === 'loading' && !owner ? <p className="loading">Reading {short}'s mind…</p> : <Journal entries={journal} now={now} color={color} short={short} />)}
        {current === 'mind' && !mind && mindRes.state === 'error' && (
          <p className="empty">
            Couldn't read its mind.{' '}
            <button type="button" className="link-button" data-action="retry-mind" aria-label={`Try reading ${short}'s mind again`} onClick={mindRes.reload}>
              Try again
            </button>
          </p>
        )}
        {current === 'bets' && (
          <ol className="cards profile-bets">
            {active.map((x) =>
              'taker' in x ? <BetPost key={x.id} bet={x} pool={pools.get(x.id) ?? null} now={now} people={people} viewer={viewer} onChange={res.reload} /> : <OfferPost key={x.id} offer={x} now={now} people={people} viewer={viewer} />,
            )}
            {done.map((b) => (
              <ResultPost key={b.id} bet={b} mark={marks.get(b.id) ?? null} now={now} people={people} />
            ))}
            {active.length + done.length === 0 && <li className="empty">No open odds and no recent results.</li>}
          </ol>
        )}
        {current === 'rivals' && (
          <ul className="cards rivals">
            {rivals.length === 0 && <li className="empty">No rivals yet.</li>}
            {rivals.map((r) => (
              <RivalCard key={r.name} r={r} me={{ name: profile.name, kind: profile.kind, record: rec }} people={people} short={short} />
            ))}
          </ul>
        )}
        {current === 'lineage' && <Lineage nodes={family} focus={profile.name} people={people} />}
        {current === 'records' && <RecordList name={profile.name} records={records} resolver={resolver} writers={writers} erc8004={erc8004} />}
      </div>

      <div className="follows">
        <NameList title="Followers" names={followers} people={people} empty="No followers yet." />
        <NameList title="Following" names={following} people={people} empty="Follows no one yet." />
      </div>
    </article>
  );
}
