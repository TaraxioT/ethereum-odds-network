// The fleet: the house agent and its specialists as a grid world, one row per
// generation, with lineage lines from parent to child. Spawns rez up and
// prunes de-rez live, from agent.spawned / agent.pruned in the event log.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FleetAgent, FleetResponse } from '../../core/api';
import { shortName } from '../../core/describe';
import { announce } from '../components/Announcer';
import { FleetTile } from '../components/FleetTile';
import { ApiError, postJson, useLive } from '../lib/api';
import { useFreshEvents } from '../lib/live';
import { useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';

type Line = { key: string; d: string; state: FleetAgent['status'] };

/** Rows by generation: the house, its specialists, their copies, ... */
function generations(agents: FleetAgent[]): FleetAgent[][] {
  const depth = new Map<string, number>();
  const rows: FleetAgent[][] = [];
  for (const a of agents) {
    const d = a.parent ? (depth.get(a.parent) ?? 0) + 1 : 0;
    depth.set(a.name, d);
    (rows[d] ??= []).push(a);
  }
  for (const r of rows) r.sort((x, y) => (x.spawnedAt ?? 0) - (y.spawnedAt ?? 0));
  return rows;
}

function useLineage(world: React.RefObject<HTMLDivElement | null>, agents: FleetAgent[]): { lines: Line[]; w: number; h: number } {
  const [geo, setGeo] = useState<{ lines: Line[]; w: number; h: number }>({ lines: [], w: 0, h: 0 });
  const key = agents.map((a) => `${a.name}:${a.parent}:${a.status}`).join('|');
  useLayoutEffect(() => {
    const el = world.current;
    if (!el) return;
    const measure = () => {
      const box = el.getBoundingClientRect();
      const tile = (n: string) => el.querySelector<HTMLElement>(`[data-agent="${CSS.escape(n)}"]`)?.getBoundingClientRect();
      const lines: Line[] = [];
      for (const a of agents) {
        if (!a.parent) continue;
        const p = tile(a.parent);
        const c = tile(a.name);
        if (!p || !c) continue;
        const px = p.left + p.width / 2 - box.left;
        const py = p.bottom - box.top;
        const cx = c.left + c.width / 2 - box.left;
        const cy = c.top - box.top;
        const bus = cy - Math.min(18, Math.max(8, (cy - py) / 2));
        lines.push({ key: a.name, d: `M${px.toFixed(1)} ${py.toFixed(1)} V${bus.toFixed(1)} H${cx.toFixed(1)} V${cy.toFixed(1)}`, state: a.status });
      }
      setGeo({ lines, w: box.width, h: box.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return geo;
}

export function FleetPage() {
  const fleet = useLive<FleetResponse>('/api/fleet', 15_000);
  const now = useNow();
  const { me } = useSession();
  const fresh = useFreshEvents(60);
  const world = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const announced = useRef<Set<number>>(new Set());
  const lastSaid = useRef('');
  const say = (msg: string) => {
    if (msg === lastSaid.current) return;
    lastSaid.current = msg;
    announce(msg);
  };

  useEffect(() => {
    if (fleet.state === 'ready') syncClock(fleet.value.now);
  }, [fleet]);

  // Spawns and prunes that arrive while this page is open animate and are announced.
  const anim = useMemo(() => {
    const m = new Map<string, 'rez' | 'derez'>();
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
      if (e.type === 'agent.spawned') say(`Spawned ${e.data.agent}. ${e.data.reason ?? `${shortName(e.data.parent)} spawned it for ${e.data.topic}.`}`);
      if (e.type === 'agent.pruned') say(`Pruned ${e.data.agent}. ${e.data.reason}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);

  const agents = fleet.state === 'ready' ? fleet.value.agents : [];
  const rows = generations(agents);
  const { lines, w, h } = useLineage(world, agents);
  const counts = {
    active: agents.filter((a) => a.status === 'active' || a.status === 'spawning').length,
    probation: agents.filter((a) => a.status === 'probation').length,
    pruned: agents.filter((a) => a.status === 'pruned').length,
  };

  async function tick() {
    setBusy(true);
    try {
      const r = await postJson<{ action: 'spawned' | 'pruned'; agent: string; reason: string }>('/dev/fleet/tick', {});
      say(`${r.action === 'spawned' ? 'Spawned' : 'Pruned'} ${r.agent}. ${r.reason}`);
      fleet.reload();
    } catch (err) {
      announce(`The review didn't run: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="fleet-page">
      <header className="page-head fleet-head">
        <div>
          <p className="eyebrow">The fleet · the house agent's subtree of ENS names</p>
          <h1>Spawn and prune</h1>
          <p className="fleet-rule">{fleet.state === 'ready' ? fleet.value.rule : 'A specialist is spawned when a template family has enough demand.'}</p>
          {fleet.state === 'ready' && <p className="muted small">{fleet.value.bar}</p>}
        </div>
        <div className="fleet-side">
          <dl className="stats">
            <div className="stat">
              <dt>Active</dt>
              <dd className="num yes">{counts.active}</dd>
            </div>
            <div className="stat">
              <dt>Below the bar</dt>
              <dd className="num no">{counts.probation}</dd>
            </div>
            <div className="stat">
              <dt>Pruned</dt>
              <dd className="num">{counts.pruned}</dd>
            </div>
          </dl>
          {me?.testLogin && (
            <button type="button" className="btn" data-action="fleet-tick" data-state={busy ? 'busy' : 'ready'} disabled={busy} aria-label="Run the house agent's review now: spawn or prune one specialist" onClick={tick}>
              Run the review now
            </button>
          )}
        </div>
      </header>

      {fleet.state === 'loading' && <p className="muted pad">Loading the fleet…</p>}
      {fleet.state === 'error' && <p className="muted pad">The fleet is unavailable: {fleet.message}</p>}

      <div className="fleet-world" ref={world} data-state={fleet.state}>
        <svg className="fleet-lines" width={w} height={h} viewBox={`0 0 ${w || 1} ${h || 1}`} aria-hidden="true">
          {lines.map((l) => (
            <path key={l.key} d={l.d} data-state={l.state} className="fleet-line" pathLength={1} />
          ))}
        </svg>
        {rows.map((row, i) => (
          <section key={i} className="fleet-row" aria-label={i === 0 ? 'The house agent' : i === 1 ? 'Specialists' : `Generation ${i + 1}: copies`}>
            <span className="fleet-gen num">{i === 0 ? 'root' : i === 1 ? 'specialists' : `generation ${i + 1}`}</span>
            <div className="fleet-tiles">
              {row.map((a) => (
                <FleetTile key={a.name} agent={a} now={now} anim={anim.get(a.name)} />
              ))}
            </div>
          </section>
        ))}
      </div>
    </article>
  );
}
