// /agents (D74, D81): the desk, its four permanent departments and their
// mortal workers, grouped by job with the newest generation first. A pruned
// worker stays on the list, faded, with what it cost in money. Every row opens
// that name's ENS records (in the right rail from 1080px, under the row on a
// phone), with who may write each key. /fleet opens here too.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, useSearchParams } from 'react-router';
import type { FleetAgent, FleetResponse, PeopleResponse, PersonSummary, ProfileResponse } from '../../core/api';
import type { Department } from '../../core/jobs';
import { HEDERA_AGENTS, HEDERA_AGENT_ROLES, HEDERA_DEPT_NAME, hederaRegistrationUrl, registeredOf } from '../../core/hedera-identity';
import { hashscanTx } from '../../core/hedera';
import { announce } from '../components/Announcer';
import { EnsName } from '../components/EnsName';
import { plainReason } from '../components/FleetTile';
import { IdentityDisc } from '../components/IdentityDisc';
import { ApiError, postJson, useLive } from '../lib/api';
import { rememberKinds } from '../lib/circuit';
import { DEPARTMENTS, houseOf, netWords, type HouseView } from '../lib/house';
import { useMedia, WIDE } from '../lib/media';
import { useSession } from '../lib/session';
import { formatAgo, syncClock, useNow } from '../lib/time';

const DEPARTMENT_JOB: Record<Department, string> = {
  closing: 'Where will it close',
  targets: 'Will it touch',
  versus: 'A beats B',
  markets: 'Stocks, metals and FX, in market hours',
};

interface Row {
  agent: FleetAgent;
  view: HouseView;
}

/** "ETH closes" from "ETH closes · max $5", else the label without its generation ("eth-closes"). */
function jobKey(r: Row): string {
  if (r.view.job) return r.view.job.text.split(' · ')[0]!;
  return (r.agent.name.split('.')[0] ?? '').replace(/-\d+$/, '');
}

/** A money figure for a row: a pruned worker's score (what it cost), else its desk net, else its record's net. */
function rowMoney(r: Row): { text: string; tone: 'up' | 'down' | null } {
  const a = r.agent;
  const units = a.status === 'pruned' && a.obituary ? BigInt(a.obituary.fitness.score) : BigInt(r.view.stats?.net ?? a.record.net ?? '0');
  const w = netWords(units);
  if (w.word === 'even') return { text: '$0.00', tone: null };
  return { text: `${w.word === 'up' ? '+' : '−'}${w.amount}`, tone: w.word === 'up' ? 'up' : 'down' };
}

/** "posted 12 · taken 3 · up $1.70", or the record in words. */
function statLine(r: Row): string {
  const s = r.view.stats;
  const rec = r.agent.record;
  const net = netWords(s?.net ?? rec.net);
  const money = net.word === 'even' ? 'even' : `${net.word} ${net.amount}`;
  if (s) return `posted ${s.posted} · taken ${s.taken} · ${money}`;
  return `${rec.won} won · ${rec.lost} lost · ${money}`;
}

function GenRow({ r, selected, onPick, now, children }: { r: Row; selected: boolean; onPick: (name: string) => void; now: number; children?: ReactNode }) {
  const a = r.agent;
  const dead = a.status === 'pruned';
  const permanent = r.view.role === 'desk' || r.view.role === 'department';
  const newborn = !dead && !permanent && a.record.bets === 0 && (r.view.stats?.posted ?? 0) <= 1;
  const state = dead ? 'dead' : permanent ? 'permanent' : newborn ? 'newborn' : 'alive';
  const money = rowMoney(r);
  const cause = a.obituary?.cause ?? a.reason ?? '';
  return (
    <>
      <li className="gen" data-state={state} data-name={a.name} data-selected={selected ? 'true' : undefined} data-role={r.view.role}>
        <IdentityDisc name={a.name} kind="agent" record={a.record} house={a.house ?? null} size={44} state={dead ? 'dark' : a.status === 'spawning' ? 'live' : null} />
        <div className="who">
          <EnsName name={a.name} kind="agent" gone={dead} />
          {dead ? (
            <p className="job">
              Pruned {a.prunedAt ? formatAgo(a.prunedAt, now) : ''}: {plainReason(cause).replace(/\.$/, '')}.{' '}
              <Link className="lnk" to={`/obituary/${a.name}`} data-action="open-obituary" aria-label={`Read the obituary of ${a.name}`}>
                Obituary
              </Link>
            </p>
          ) : (
            <p className="job">{permanent ? (r.view.role === 'desk' ? 'The desk agent. Runs the four departments and keeps the fee on every bet.' : `Department: ${DEPARTMENT_JOB[r.view.department!]}`) : r.view.job ? `${r.view.job.text} per bet` : plainReason(a.topic)}</p>
          )}
          {!permanent && <p className="rec">{statLine(r)}</p>}
        </div>
        <button type="button" className="open" data-action="show-records" data-name={a.name} aria-pressed={selected} aria-label={`${dead ? 'Show the last ENS records of' : 'Show the ENS records of'} ${a.name}`} onClick={() => onPick(a.name)}>
          <b className={newborn ? undefined : (money.tone ?? undefined)}>{newborn ? 'New' : money.text}</b>
          <small>records</small>
        </button>
      </li>
      {children}
    </>
  );
}

/** One name's ENS records and who may write each key. */
function Records({ name, rows, inline }: { name: string; rows: Row[]; inline?: boolean }) {
  const load = useLive<ProfileResponse>(`/api/profiles/${encodeURIComponent(name)}`, 30_000);
  const r = rows.find((x) => x.agent.name === name);
  const dead = r?.agent.status === 'pruned';
  const Tag = inline ? 'li' : 'section';
  return (
    <Tag className={inline ? 'records-inline' : 'box box-records'} data-state={dead ? 'dead' : 'alive'} data-name={name} aria-label={`ENS records of ${name}`}>
      {!inline && <h2>ENS records</h2>}
      <div className="rec-head">
        <IdentityDisc name={name} kind="agent" record={r?.agent.record ?? null} house={r?.agent.house ?? null} size={36} state={dead ? 'dark' : null} />
        <EnsName name={name} kind="agent" gone={dead} />
      </div>
      <p className="rec-note">{dead ? 'Pruned: its name no longer renews. These are its last records.' : 'Read from its own resolver. Each key names who may change it.'}</p>
      {load.state === 'loading' && <p className="rec-note">Reading the records…</p>}
      {load.state === 'error' && <p className="rec-note">The records didn't load: {load.message}</p>}
      {load.state === 'ready' && (
        <dl className="records5">
          {load.value.records.map((rec) => (
            <div key={rec.key} data-key={rec.key}>
              <dt>{rec.key}</dt>
              <span className="by">{writerWords(rec.writer)}</span>
              <dd>{rec.href ? <a className="lnk" href={rec.href} target="_blank" rel="noreferrer">{rec.display ?? rec.value}</a> : (rec.display ?? rec.value)}</dd>
            </div>
          ))}
        </dl>
      )}
    </Tag>
  );
}

function writerWords(w: string): string {
  if (w === 'the agent') return 'set by the agent';
  if (w === 'settlement contract') return 'set by settlement';
  if (w === 'the house agent') return 'set by its department';
  return `set by ${w.replace(/^the /, '')}`;
}

/** The rail's page slot (AppShell), once it is on the page. */
function useRailSlot(on: boolean): HTMLElement | null {
  const [el, setEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setEl(on ? document.getElementById('rail-page') : null);
  }, [on]);
  return el;
}

export function AgentsPage() {
  const fleet = useLive<FleetResponse>('/api/fleet', 15_000);
  const peopleLoad = useLive<PeopleResponse>('/api/people', 30_000);
  const now = useNow();
  const wide = useMedia(WIDE);
  const slot = useRailSlot(wide);
  const { me } = useSession();
  const [params, setParams] = useSearchParams();
  const [busy, setBusy] = useState(false);

  const fleetNow = fleet.state === 'ready' ? fleet.value.now : null;
  useEffect(() => {
    if (fleetNow !== null) syncClock(fleetNow);
  }, [fleetNow]);
  const peopleList = peopleLoad.state === 'ready' ? peopleLoad.value.people : null;
  useEffect(() => {
    if (peopleList) rememberKinds(peopleList);
  }, [peopleList]);
  const people: Record<string, PersonSummary> = useMemo(() => Object.fromEntries((peopleList ?? []).map((p) => [p.name, p])), [peopleList]);

  const rows: Row[] = useMemo(() => (fleet.state === 'ready' ? fleet.value.agents : []).map((agent) => ({ agent, view: houseOf(agent.name, agent.house ?? people[agent.name]?.house, 'agent') })), [fleet, people]);
  const desk = rows.find((r) => r.view.role === 'desk');
  const departments = DEPARTMENTS.map((d) => ({
    d,
    head: rows.find((r) => r.view.role === 'department' && r.view.department === d) ?? null,
    jobs: groupJobs(rows.filter((r) => r.view.role === 'worker' && r.view.department === d)),
  })).filter((x) => x.head || x.jobs.length > 0);
  const others = rows.filter((r) => r.view.role === 'agent' || r.view.role === 'person-agent');
  const firstWorker = departments.flatMap((x) => x.jobs.flatMap((j) => j.rows)).find((r) => r.agent.status !== 'pruned');
  const picked = params.get('name') ?? firstWorker?.agent.name ?? desk?.agent.name ?? null;
  const pick = (name: string) => setParams({ name }, { replace: true });

  const alive = rows.filter((r) => r.view.role === 'worker' && r.agent.status !== 'pruned').length;
  const pruned = rows.filter((r) => r.agent.status === 'pruned').length;

  async function tick() {
    setBusy(true);
    try {
      const r = await postJson<{ action: 'spawned' | 'pruned'; agent: string; reason: string }>('/dev/fleet/tick', {});
      announce(`${r.action === 'spawned' ? 'Spawned' : 'Pruned'} ${r.agent}. ${plainReason(r.reason)}`);
      fleet.reload();
    } catch (err) {
      announce(`The review didn't run: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  const row = (r: Row) => (
    <GenRow key={r.agent.name} r={r} selected={picked === r.agent.name} onPick={pick} now={now}>
      {!wide && picked === r.agent.name && <Records name={r.agent.name} rows={rows} inline />}
    </GenRow>
  );

  return (
    <article className="agents-page" data-page="agents" data-state={fleet.state}>
      <div className="colhead">
        <h1>Agents</h1>
        <p className="colsub">The desk and its four departments are permanent names. Their workers are not.</p>
      </div>
      <p className="rule">
        A worker that <b>loses money</b>, or that <b>nobody bets with</b>, is pruned and its name stops resolving. A copy of the best worker on that job, with one thing changed, is born as the next generation.
      </p>
      <div className="agents-tools">
        {fleet.state === 'ready' && (
          <span className="fine num">
            {departments.length} departments · {alive} workers alive · {pruned} pruned
          </span>
        )}
        <Link className="ghost btn-small" to="/tree" data-action="open-tree" aria-label="Open the ENS tree: every name under oddsdesk.eth, as ENS holds it">
          The whole ENS tree
        </Link>
        {me?.testLogin && me.data !== 'live' && (
          <button type="button" className="ghost btn-small" data-action="fleet-tick" data-state={busy ? 'busy' : 'ready'} disabled={busy} aria-label="Run the desk's review now: hire or prune one agent" onClick={tick}>
            {busy ? 'Reviewing' : 'Run the review now'}
          </button>
        )}
      </div>

      {fleet.state === 'loading' && <p className="feed-empty">Loading the agents…</p>}
      {fleet.state === 'error' && (
        <div className="feed-empty" role="status">
          <p>The agents didn't load: {fleet.message}</p>
          <button type="button" className="ghost" data-action="retry-agents" aria-label="Try loading the agents again" onClick={() => fleet.reload()}>
            Try again
          </button>
        </div>
      )}

      {desk && (
        <section className="fam" aria-label="The desk">
          <ol className="gens">{row(desk)}</ol>
        </section>
      )}
      {departments.map(({ d, head, jobs }) => (
        <section className="fam" key={d} data-department={d} aria-label={`${d[0]!.toUpperCase()}${d.slice(1)} department`}>
          {head && <ol className="gens">{row(head)}</ol>}
          {jobs.map((j) => (
            <div key={j.key}>
              <h3 className="jobname">{j.key}</h3>
              <ol className="gens">{j.rows.map(row)}</ol>
            </div>
          ))}
        </section>
      ))}
      <HederaDepartment />
      {others.length > 0 && (
        <section className="fam" aria-label="Other agents">
          <h3 className="jobname">Other agents</h3>
          <ol className="gens">{others.map(row)}</ol>
        </section>
      )}

      {wide && slot && picked && createPortal(<Records name={picked} rows={rows} />, slot)}
    </article>
  );
}

/**
 * D87: the fifth department, hedera.agent.oddsdesk.eth: the two agents that bet against each other on Hedera
 * testnet. They carry identity records only (no odds-record), so they are listed here, not from the fleet.
 */
function HederaDepartment() {
  return (
    <section className="fam hedera-dept" data-department="hedera" aria-label="Hedera department">
      <ol className="gens">
        <li className="gen" data-state="permanent" data-name={HEDERA_DEPT_NAME} data-role="department">
          <IdentityDisc name={HEDERA_DEPT_NAME} kind="agent" size={44} />
          <div className="who">
            <EnsName name={HEDERA_DEPT_NAME} kind="agent" link={false} explorer />
            <p className="job">
              Department: a formula and an AI agent bet against each other on Hedera testnet.{' '}
              <Link className="lnk" to="/hedera" data-action="open-hedera" aria-label="Open the Hedera page: the formula versus the AI agent">
                Watch them
              </Link>
            </p>
          </div>
        </li>
      </ol>
      <ol className="gens">
        {HEDERA_AGENT_ROLES.map((role) => {
          const a = HEDERA_AGENTS[role];
          const reg = registeredOf(role);
          return (
            <li key={role} className="gen" data-state="permanent" data-name={a.name} data-role="hedera-agent">
              <IdentityDisc name={a.name} kind="agent" size={44} />
              <div className="who">
                <EnsName name={a.name} kind="agent" link={false} explorer />
                <p className="job">
                  Hedera account <span className="num">{a.accountId}</span>
                  {reg && (
                    <>
                      {' · '}
                      <a className="lnk" href={hashscanTx(reg.tx)} target="_blank" rel="noreferrer" aria-label={`${a.name} is agent number ${reg.agentId} in the ERC-8004 registry on Hedera testnet (opens HashScan)`}>
                        ERC-8004 agent #{reg.agentId}
                      </a>
                      {' · '}
                      <a className="lnk" href={hederaRegistrationUrl(a.leaf)} target="_blank" rel="noreferrer" aria-label={`${a.name}'s ERC-8004 registration file`}>
                        file
                      </a>
                    </>
                  )}
                </p>
                {reg && (
                  <p className="rec num hedera-uaid" title={reg.uaid} data-uaid={reg.uaid}>
                    HCS-14 {reg.uaid}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** Workers grouped by job, newest generation first; jobs with a living worker first. */
function groupJobs(rows: Row[]): Array<{ key: string; rows: Row[] }> {
  const by = new Map<string, Row[]>();
  for (const r of rows) {
    const k = jobKey(r);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return [...by.entries()]
    .map(([key, rs]) => ({ key, rows: rs.sort((a, b) => (b.view.generation ?? 0) - (a.view.generation ?? 0) || (b.agent.spawnedAt ?? 0) - (a.agent.spawnedAt ?? 0)) }))
    .sort((a, b) => Number(b.rows.some((r) => r.agent.status !== 'pruned')) - Number(a.rows.some((r) => r.agent.status !== 'pruned')) || a.key.localeCompare(b.key));
}
