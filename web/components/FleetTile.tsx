// Family (D58): the house agent's family tree as a lineage tree of discs. The
// house is the root; each child is nested under the agent that spawned it,
// joined by a hairline in the parent's colour. A spawn rezzes in as a small
// card with its thesis; a prune derezzes the disc and its name is not renewed.
// Agents pruned earlier are folded away under "Pruned (n)".

import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { FleetAgent, FleetResponse, PersonSummary } from '../../core/api';
import { shortName } from '../../core/describe';
import type { LineageNode } from '../../core/grid';
import type { LineageResponse } from '../../core/mind';
import { formatUsd } from '../../core/money';
import type { ProfileRecord } from '../../core/types';
import { ApiError, postJson, useLive } from '../lib/api';
import { circuitColor } from '../lib/circuit';
import { useFreshEvents } from '../lib/live';
import { recordWords } from '../lib/records';
import { useSession } from '../lib/session';
import { formatAgo, syncClock, useNow } from '../lib/time';
import { announce } from './Announcer';
import { Stamp } from './Card';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';

type Status = FleetAgent['status'];
type Anim = 'rez' | 'derez';

export interface FamilyNode {
  name: string;
  parent: string | null;
  status: Status;
  /** alive or sleeping, from the lineage (agents' minds). */
  awake: 'alive' | 'sleeping' | null;
  topic: string | null;
  settings: string | null;
  thesis: string | null;
  reason: string | null;
  record: ProfileRecord | null;
  spawnedAt: number | null;
  prunedAt: number | null;
  nameState: string | null;
  kids: FamilyNode[];
}

/**
 * Raw settings ("family=head-to-head; margin=3%; max pot=$20") in plain words:
 * ["keeps $3 of every $100 matched", "max pot $20"]. Anything else is dropped.
 */
export function settingsWords(settings: string | null | undefined): string[] {
  if (!settings) return [];
  const out: string[] = [];
  for (const part of settings.split(';')) {
    const [k, v] = part.split('=').map((x) => x.trim());
    if (!k || !v) continue;
    const key = k.toLowerCase();
    if (key === 'margin') {
      const n = Number(v.replace('%', ''));
      if (Number.isFinite(n)) out.push(`keeps $${n} of every $100 matched`);
    } else if (key === 'max pot' || key === 'maxpot' || key === 'max_pot') {
      out.push(`max pot ${v.startsWith('$') ? v : `$${v}`}`);
    }
  }
  return out;
}

/** A spawn or prune reason with any margin written in money: "margin 3% instead of 4%" → "keeps $3 of every $100 matched instead of $4". */
export function plainReason(text: string | null | undefined): string {
  return (text ?? '')
    .replace(/,?\s*(?:with )?margin[ =](\d+(?:\.\d+)?)% instead of (\d+(?:\.\d+)?)%/gi, (_m, a: string, b: string) => `, keeping $${a} of every $100 matched instead of $${b}`)
    .replace(/margin[ =](\d+(?:\.\d+)?)%/gi, (_m, a: string) => `keeps $${a} of every $100 matched`);
}

const STATUS_WORD: Record<Status, string> = {
  active: 'alive',
  probation: 'below the keep line',
  pruned: 'pruned',
  spawning: 'just spawned',
};

function statusWord(n: FamilyNode): string {
  if (n.status === 'active' && n.awake === 'sleeping') return 'sleeping';
  return STATUS_WORD[n.status];
}

function prunedNote(n: FamilyNode): string {
  if (n.nameState === 'lapsed') return 'Name not renewed, now lapsed';
  if (n.nameState === 'unregistered') return 'Name not renewed, removed from the registry';
  return 'Name not renewed, left to expire';
}

/** One tree from the fleet (authoritative for status) and the lineage (theses, alive or sleeping). */
export function buildFamily(fleet: FleetAgent[], lineage: LineageNode[], people: Record<string, PersonSummary>): FamilyNode[] {
  const nodes = new Map<string, FamilyNode>();
  const order: string[] = [];
  const put = (name: string) => {
    let n = nodes.get(name);
    if (!n) {
      n = { name, parent: null, status: 'active', awake: null, topic: null, settings: null, thesis: null, reason: null, record: null, spawnedAt: null, prunedAt: null, nameState: null, kids: [] };
      nodes.set(name, n);
      order.push(name);
    }
    return n;
  };
  for (const a of fleet) {
    const n = put(a.name);
    n.parent = a.parent;
    n.status = a.status;
    n.topic = a.topic;
    n.settings = a.settings ?? null;
    n.reason = a.reason ?? null;
    n.record = a.record;
    n.spawnedAt = a.spawnedAt ?? null;
    n.prunedAt = a.prunedAt ?? null;
    n.nameState = a.nameState ?? null;
  }
  for (const l of lineage) {
    const known = nodes.has(l.name);
    const n = put(l.name);
    if (!known) {
      n.parent = l.parent;
      n.status = l.status === 'pruned' ? 'pruned' : 'active';
    }
    if (l.status !== 'pruned') n.awake = l.status;
    n.thesis = l.thesis ?? null;
    n.nameState ??= l.nameState ?? null;
  }
  for (const n of nodes.values()) n.record = people[n.name]?.record ?? n.record;
  const roots: FamilyNode[] = [];
  for (const name of order) {
    const n = nodes.get(name)!;
    const p = n.parent ? nodes.get(n.parent) : undefined;
    if (p && p !== n) p.kids.push(n);
    else roots.push(n);
  }
  const sort = (xs: FamilyNode[]) => {
    xs.sort((a, b) => (a.spawnedAt ?? 0) - (b.spawnedAt ?? 0));
    for (const x of xs) sort(x.kids);
  };
  sort(roots);
  return roots;
}

const hasLiving = (n: FamilyNode): boolean => n.kids.some((k) => k.status !== 'pruned' || hasLiving(k));

/** One agent: its disc on the tree, name, record, status, settings in words, thesis. */
export function FleetTile({ node, now, anim, folded }: { node: FamilyNode; now: number; anim?: Anim | undefined; folded?: boolean }) {
  const pruned = node.status === 'pruned';
  const color = circuitColor(node.name, 'agent');
  const settings = settingsWords(node.settings);
  const root = !node.parent;
  const why = anim === 'rez' || node.status === 'spawning' ? plainReason(node.reason) : null;
  return (
    <article
      className="fleet-tile"
      data-agent={node.name}
      data-state={node.status}
      data-anim={anim}
      data-folded={folded ? 'true' : undefined}
      data-root={root ? 'true' : undefined}
      aria-label={`${node.name}: ${statusWord(node)}`}
      style={{ ['--c' as string]: color } as CSSProperties}
    >
      <span className="ft-disc">
        <IdentityDisc name={node.name} kind="agent" record={node.record} size={root ? 56 : 44} parent={node.parent} mark={pruned ? 'lost' : null} state={node.awake === 'sleeping' && !pruned ? 'dark' : null} />
      </span>
      <div className="ft-main">
        <h3 className="ft-name">
          <EnsName name={node.name} kind="agent" link={!pruned} />
        </h3>
        <p className="ft-record num">{recordWords(node.record)}</p>
        <p className="ft-status" hidden={pruned}>
          <span className="ft-state" data-state={node.status} data-awake={node.awake ?? undefined}>
            {statusWord(node)}
          </span>
        </p>
        {settings.length > 0 && !pruned && <p className="ft-settings">{settings.join(' · ')}</p>}
        {node.thesis && !pruned && (
          <blockquote className="ft-thesis">
            <p>{node.thesis}</p>
          </blockquote>
        )}
        {why && <p className="ft-why">{why}</p>}
        {pruned && (
          <p className="ft-pruned">
            <Stamp tone="hostile">Pruned</Stamp>
            <span>
              {prunedNote(node)}
              {node.prunedAt ? `, ${formatAgo(node.prunedAt, now)}` : ''}.
            </span>
          </p>
        )}
      </div>
    </article>
  );
}

function TreeNodes({ nodes, now, anim, parentColor }: { nodes: FamilyNode[]; now: number; anim: Map<string, Anim>; parentColor?: string }) {
  const shown = nodes.filter((n) => !(n.status === 'pruned' && !anim.has(n.name) && !hasLiving(n)));
  if (shown.length === 0) return null;
  return (
    <ul className={parentColor ? 'tree-kids' : 'tree'} style={parentColor ? ({ ['--pc' as string]: parentColor } as CSSProperties) : undefined}>
      {shown.map((n) => (
        <li key={n.name} className="tree-node" data-agent={n.name} data-root={n.parent ? undefined : 'true'}>
          {parentColor && <i className="fleet-line" data-state={n.status} data-anim={anim.get(n.name)} aria-hidden="true" />}
          <FleetTile node={n} now={now} anim={anim.get(n.name)} />
          <TreeNodes nodes={n.kids} now={now} anim={anim} parentColor={circuitColor(n.name, 'agent')} />
        </li>
      ))}
    </ul>
  );
}

function folded(roots: FamilyNode[], anim: Map<string, Anim>): FamilyNode[] {
  const out: FamilyNode[] = [];
  const walk = (n: FamilyNode) => {
    if (n.status === 'pruned' && !anim.has(n.name) && !hasLiving(n)) {
      out.push(n);
      // Its pruned children are folded with it.
      const all = (m: FamilyNode) => m.kids.forEach((k) => (out.push(k), all(k)));
      all(n);
      return;
    }
    n.kids.forEach(walk);
  };
  roots.forEach(walk);
  return out.sort((a, b) => (b.prunedAt ?? 0) - (a.prunedAt ?? 0));
}

function TreeSkeleton() {
  return (
    <ul className="tree tree-skeleton" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <li key={i} className="skel-node" style={{ marginLeft: i === 0 ? 0 : 48 }}>
          <span className="skel skel-disc" />
          <span className="skel-lines">
            <span className="skel skel-line" style={{ width: '58%' }} />
            <span className="skel skel-line" style={{ width: '38%' }} />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The Family segment: rule, counts, the review button (test sessions), the tree, and the folded pruned agents. */
export function FamilyTree({ people }: { people: Record<string, PersonSummary> }) {
  const fleet = useLive<FleetResponse>('/api/fleet', 15_000);
  const lineage = useLive<LineageResponse>('/api/lineage', 30_000);
  const now = useNow();
  const { me } = useSession();
  const fresh = useFreshEvents(60);
  const [busy, setBusy] = useState(false);
  const [showPruned, setShowPruned] = useState(false);
  const announced = useRef<Set<number>>(new Set());
  const lastSaid = useRef('');
  const say = (msg: string) => {
    if (msg === lastSaid.current) return;
    lastSaid.current = msg;
    announce(msg);
  };

  // Sync once per response (keyed on its `now`), never on every render with a stale value.
  const fleetNow = fleet.state === 'ready' ? fleet.value.now : null;
  useEffect(() => {
    if (fleetNow !== null) syncClock(fleetNow);
  }, [fleetNow]);

  // Spawns and prunes that arrive while this page is open animate and are announced.
  const anim = useMemo(() => {
    const m = new Map<string, Anim>();
    for (const e of [...fresh].reverse()) {
      if (e.type === 'agent.spawned') m.set(e.data.agent, 'rez');
      if (e.type === 'agent.pruned') m.set(e.data.agent, 'derez');
    }
    return m;
  }, [fresh]);
  useEffect(() => {
    for (const e of fresh) {
      if (announced.current.has(e.seq)) continue;
      announced.current.add(e.seq);
      if (e.type === 'agent.spawned') say(`Spawned ${e.data.agent}. ${e.data.reason ? plainReason(e.data.reason) : `${shortName(e.data.parent)} spawned it for ${e.data.topic}.`}`);
      if (e.type === 'agent.pruned') say(`Pruned ${e.data.agent}. ${plainReason(e.data.reason)}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);

  const agents = fleet.state === 'ready' ? fleet.value.agents : [];
  const nodes = lineage.state === 'ready' ? lineage.value.nodes : [];
  const roots = useMemo(() => buildFamily(agents, nodes, people), [agents, nodes, people]);
  const fold = folded(roots, anim);
  const counts = {
    alive: agents.filter((a) => a.status === 'active' || a.status === 'spawning').length,
    below: agents.filter((a) => a.status === 'probation').length,
    pruned: agents.filter((a) => a.status === 'pruned').length,
  };
  const ready = fleet.state === 'ready';

  async function tick() {
    setBusy(true);
    try {
      const r = await postJson<{ action: 'spawned' | 'pruned'; agent: string; reason: string }>('/dev/fleet/tick', {});
      say(`${r.action === 'spawned' ? 'Spawned' : 'Pruned'} ${r.agent}. ${plainReason(r.reason)}`);
      fleet.reload();
      lineage.reload();
    } catch (err) {
      announce(`The review didn't run: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  const house = agents.find((a) => !a.parent);

  return (
    <section className="family" aria-label="Family" data-state={fleet.state}>
      <div className="family-head">
        <p className="fleet-rule">{ready ? fleet.value.rule : 'A specialist is spawned when a template family has enough demand.'}</p>
        {ready && (
          <p className="family-counts num">
            {[`${counts.alive} alive`, counts.below > 0 ? `${counts.below} below the keep line` : null, `${counts.pruned} pruned`, house ? `house bankroll ${formatUsd(house.bankroll)}` : null]
              .filter(Boolean)
              .join(' · ')}
          </p>
        )}
        {ready && <p className="family-bar">{fleet.value.bar}</p>}
        {me?.testLogin && (
          <button type="button" className="btn btn-small" data-tone="quiet" data-action="fleet-tick" data-state={busy ? 'busy' : 'ready'} disabled={busy} aria-label="Run the house agent's review now: spawn or prune one specialist" onClick={tick}>
            {busy ? 'Reviewing' : 'Run the review now'}
          </button>
        )}
      </div>

      {fleet.state === 'loading' && <TreeSkeleton />}
      {fleet.state === 'error' && (
        <div className="empty" role="status">
          <p>The family tree didn't load: {fleet.message}</p>
          <button type="button" className="btn btn-small" data-tone="quiet" data-action="retry-family" aria-label="Try loading the family tree again" onClick={() => fleet.reload()}>
            Try again
          </button>
        </div>
      )}
      {ready && <TreeNodes nodes={roots} now={now} anim={anim} />}

      {ready && fold.length > 0 && (
        <div className="pruned-fold" data-state={showPruned ? 'open' : 'closed'}>
          <button type="button" className="fold-toggle" data-action="show-pruned" aria-expanded={showPruned} aria-label={showPruned ? 'Hide the pruned agents' : `Show the ${fold.length} pruned agents`} onClick={() => setShowPruned((v) => !v)}>
            <span>Pruned ({fold.length})</span>
            <span className="fold-caret" aria-hidden="true">
              {showPruned ? '−' : '+'}
            </span>
          </button>
          {showPruned && (
            <ul className="pruned-list">
              {fold.map((n) => (
                <li key={n.name} className="tree-node" data-agent={n.name}>
                  <FleetTile node={n} now={now} folded />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
