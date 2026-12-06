// /control (D71): the team's admin page. Not linked from public navigation. A token field (kept in this tab's
// sessionStorage, sent as `Authorization: Bearer`) and panels for the fleet (pause, poke, brain, prune), the
// evolution loop, the kill switch, and health and money. Every control is a real button; every answer, success
// or failure, lands in the log at the bottom and on the Wire. Routes that are not there yet say
// "not available yet (404)" instead of failing (the admin contract is at the end of core/api.ts).

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { AdminMind, AdminMindsResponse, EvolutionState, FleetAgent, FleetResponse, ReviewResult } from '../../core/api';
import { BRAIN_POOL, brainLabel, type Brain, type Genome, type Obituary } from '../../core/genome';
import { formatUsd } from '../../core/money';
import { announce } from '../components/Wire';
import { AddressLink, ExplorerLink } from '../components/ChainLinks';
import { EnsName } from '../components/EnsName';
import { ObituaryCard } from '../components/LifeCards';
import { adminCall, type AdminResult } from '../lib/admin';
import { useLive } from '../lib/api';
import { signedMoney, utcWords } from '../lib/lives';
import { formatAgo, formatInWords, useNow } from '../lib/time';

const TOKEN_KEY = 'odds-desk.admin-token';

function readToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeToken(t: string | null): void {
  try {
    if (t) sessionStorage.setItem(TOKEN_KEY, t);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: the token lives only in memory */
  }
}

type Call = <T = unknown>(method: 'GET' | 'POST', path: string, body?: unknown, quiet?: boolean) => Promise<AdminResult<T>>;
type Loaded<T> = { state: 'idle' | 'loading' } | { state: 'done'; result: AdminResult<T> };

/** A button that asks once more before it acts ("Prune" → "Confirm prune"), for anything that writes on chain. */
function ConfirmButton({
  action,
  label,
  confirmLabel,
  ariaLabel,
  onConfirm,
  tone = 'hostile',
  busy,
  disabled,
}: {
  action: string;
  label: string;
  confirmLabel: string;
  ariaLabel: string;
  onConfirm: () => void;
  tone?: 'hostile' | 'quiet';
  busy?: boolean;
  disabled?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 6_000);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button
      type="button"
      className="btn btn-small"
      data-tone={armed ? 'hostile' : tone === 'hostile' ? 'quiet' : 'quiet'}
      data-action={action}
      data-state={busy ? 'busy' : armed ? 'armed' : 'ready'}
      disabled={busy || disabled}
      aria-label={armed ? `Confirm: ${ariaLabel}` : ariaLabel}
      onClick={() => {
        if (!armed) return setArmed(true);
        setArmed(false);
        onConfirm();
      }}
    >
      {busy ? 'Working' : armed ? confirmLabel : label}
    </button>
  );
}

/** The panel's state line for one GET: loading, not available yet, refused, or nothing. */
function LoadLine({ load, what }: { load: Loaded<unknown>; what: string }) {
  if (load.state !== 'done') return <p className="ctl-note">{load.state === 'idle' ? `Add the token to load ${what}.` : `Loading ${what}…`}</p>;
  const r = load.result;
  if (r.ok) return null;
  return (
    <p className="ctl-note" data-state={r.missing ? 'missing' : 'error'}>
      {r.missing ? `${what}: not available yet (404)` : `${what}: ${r.summary}`}
    </p>
  );
}

function Panel({ id, title, children, aside }: { id: string; title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <section className="ctl-panel panel" aria-labelledby={`ctl-${id}`} data-panel={id}>
      <header className="ctl-head">
        <h2 id={`ctl-${id}`} className="section-head">
          {title}
        </h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

const brainKey = (b: Brain) => `${b.model}|${b.effort}`;
const brainName = (b: Brain) => (b.model.startsWith('claude') ? `${brainLabel(b)} · ${b.effort}` : brainLabel(b));

/** One agent: what the fleet and its mind say, and its buttons. */
function MindRow({ agent, mind, call, now, onChanged }: { agent: FleetAgent | null; mind: AdminMind | null; call: Call; now: number; onChanged: () => void }) {
  const name = agent?.name ?? mind!.name;
  const genome: Genome | undefined = mind?.genome ?? agent?.genome;
  const fitness = mind?.fitness ?? agent?.fitness;
  const paused = mind?.paused ?? false;
  const pruned = agent?.status === 'pruned';
  // The desk agent is the root of the fleet: the review never prunes it, and neither does this page.
  const desk = agent ? agent.parent === null : name.split('.').length <= 3;
  const [busy, setBusy] = useState<string | null>(null);
  const [brain, setBrain] = useState(genome ? brainKey(genome) : brainKey(BRAIN_POOL[0]!));
  const [reason, setReason] = useState('Pruned by the team from the control page.');
  const [obituary, setObituary] = useState<Obituary | null>(null);

  const act = async (what: string, method: 'POST', path: string, body?: unknown) => {
    setBusy(what);
    const r = await call<{ obituary?: Obituary }>(method, path, body);
    setBusy(null);
    if (r.ok && r.body && typeof r.body === 'object' && 'obituary' in r.body && r.body.obituary) setObituary(r.body.obituary);
    if (r.ok) onChanged();
  };
  const path = (tail: string) => `/admin/minds/${encodeURIComponent(name)}/${tail}`;
  const facts = [
    agent ? (agent.status === 'active' ? 'alive' : agent.status) : mind?.state,
    (agent?.generation ?? mind?.generation) !== undefined ? `gen ${agent?.generation ?? mind?.generation}` : null,
    genome ? brainLabel(genome) : null,
    genome ? `edge ${genome.edgeCents}¢ a dollar` : null,
    fitness ? `thinking ${formatUsd(fitness.thinkingSpent)}` : mind ? `thinking today ${formatUsd(mind.spentToday)} of ${formatUsd(mind.budget)}` : null,
    fitness ? `score ${signedMoney(fitness.score)}` : null,
    agent ? `net ${signedMoney(agent.record.net)}` : fitness ? `net ${signedMoney(fitness.net)}` : null,
    fitness ? `${fitness.wakes} wakes` : null,
    mind ? (paused ? 'paused' : 'running') : null,
    mind?.wakesAt ? `wakes ${mind.wakesAt > now ? formatInWords(mind.wakesAt - now) : 'now'}` : null,
  ].filter(Boolean);

  return (
    <li className="ctl-mind" data-agent={name} data-state={pruned ? 'pruned' : paused ? 'paused' : 'running'}>
      <div className="ctl-mind-top">
        <span className="ctl-mind-name">
          <EnsName name={name} kind="agent" explorer={false} />
        </span>
        <ExplorerLink name={name} />
      </div>
      <p className="ctl-mind-facts num">{facts.join(' · ')}</p>
      {mind?.lastError && <p className="ctl-error">Last error: {mind.lastError}</p>}
      {!pruned && (
        <div className="ctl-buttons">
          <button
            type="button"
            className="btn btn-small"
            data-tone="quiet"
            data-action={paused ? 'resume-mind' : 'pause-mind'}
            data-state={busy === 'pause' ? 'busy' : 'ready'}
            disabled={busy !== null}
            aria-label={paused ? `Resume ${name}: it wakes and acts again` : `Pause ${name}: it stops waking until resumed`}
            onClick={() => void act('pause', 'POST', path(paused ? 'resume' : 'pause'))}
          >
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            className="btn btn-small"
            data-tone="quiet"
            data-action="poke-mind"
            data-state={busy === 'poke' ? 'busy' : 'ready'}
            disabled={busy !== null}
            aria-label={`Wake ${name} now`}
            onClick={() => void act('poke', 'POST', path('poke'))}
          >
            Poke
          </button>
          <span className="ctl-inline">
            <label className="sr-only" htmlFor={`brain-${name}`}>
              Brain for {name}
            </label>
            <select id={`brain-${name}`} value={brain} data-action="pick-brain" onChange={(e) => setBrain(e.target.value)}>
              {BRAIN_POOL.map((b) => (
                <option key={brainKey(b)} value={brainKey(b)}>
                  {brainName(b)}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-small"
              data-tone="quiet"
              data-action="set-brain"
              data-state={busy === 'brain' ? 'busy' : 'ready'}
              disabled={busy !== null}
              aria-label={`Set ${name}'s brain to ${brainName(BRAIN_POOL.find((b) => brainKey(b) === brain) ?? BRAIN_POOL[0]!)}`}
              onClick={() => {
                const [model, effort] = brain.split('|');
                void act('brain', 'POST', path('brain'), { model, effort });
              }}
            >
              Set brain
            </button>
          </span>
          {!desk && (
            <span className="ctl-inline ctl-prune">
              <label className="sr-only" htmlFor={`reason-${name}`}>
                Why prune {name}
              </label>
              <input id={`reason-${name}`} value={reason} onChange={(e) => setReason(e.target.value)} data-action="prune-reason" maxLength={200} />
              <ConfirmButton
                action="prune-mind"
                label="Prune"
                confirmLabel="Confirm prune"
                ariaLabel={`Prune ${name}: its name is not renewed and an obituary is written`}
                busy={busy === 'prune'}
                disabled={busy !== null || !reason.trim()}
                onConfirm={() =>
                  void act('prune', 'POST', path('prune'), {
                    reason: reason.trim(),
                  })
                }
              />
            </span>
          )}
        </div>
      )}
      {obituary && (
        <ol className="cards ctl-obit">
          <ObituaryCard obituary={obituary} now={now} />
        </ol>
      )}
    </li>
  );
}

export function ControlPage() {
  const [token, setToken] = useState(readToken);
  const [draft, setDraft] = useState('');
  const [log, setLog] = useState<Array<AdminResult & { id: number }>>([]);
  const seq = useRef(0);
  const now = useNow();
  const fleet = useLive<FleetResponse>('/api/fleet', 15_000);

  const call: Call = useCallback(
    async (method, path, body, quiet) => {
      const r = await adminCall(fetch.bind(window), token, method, path, body);
      setLog((l) => [{ ...r, id: ++seq.current }, ...l].slice(0, 60));
      if (!quiet) announce(`${method} ${path}: ${r.summary}`, r.ok ? 'ok' : 'error');
      return r as never;
    },
    [token],
  );

  const [minds, setMinds] = useState<Loaded<AdminMindsResponse>>({
    state: 'idle',
  });
  const [evo, setEvo] = useState<Loaded<EvolutionState>>({ state: 'idle' });
  const [status, setStatus] = useState<Loaded<StatusBody>>({ state: 'idle' });
  const [review, setReview] = useState<AdminResult<ReviewResult> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const loadMinds = useCallback(async () => {
    setMinds({ state: 'loading' });
    setMinds({
      state: 'done',
      result: await call<AdminMindsResponse>('GET', '/admin/minds', undefined, true),
    });
  }, [call]);
  const loadEvo = useCallback(async () => {
    setEvo({ state: 'loading' });
    setEvo({
      state: 'done',
      result: await call<EvolutionState>('GET', '/admin/evolution', undefined, true),
    });
  }, [call]);
  const loadStatus = useCallback(async () => {
    setStatus({ state: 'loading' });
    setStatus({
      state: 'done',
      result: await call<StatusBody>('GET', '/admin/status', undefined, true),
    });
  }, [call]);

  useEffect(() => {
    if (!token) return;
    void loadMinds();
    void loadEvo();
    void loadStatus();
  }, [token, loadMinds, loadEvo, loadStatus]);

  const saveToken = (e: FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    writeToken(t);
    setToken(t);
    setDraft('');
    announce('Admin token saved for this tab.');
  };
  const forget = () => {
    writeToken(null);
    setToken('');
    setMinds({ state: 'idle' });
    setEvo({ state: 'idle' });
    setStatus({ state: 'idle' });
    announce('Admin token forgotten.');
  };

  const run = async (what: string, method: 'POST', path: string, body?: unknown, after?: () => void) => {
    setBusy(what);
    const r = await call(method, path, body);
    setBusy(null);
    if (r.ok) after?.();
    return r;
  };

  const agents = fleet.state === 'ready' ? fleet.value.agents : [];
  const mindList = minds.state === 'done' && minds.result.ok ? (minds.result.body?.minds ?? []) : [];
  const names = [...new Set([...agents.map((a) => a.name), ...mindList.map((m) => m.name)])];
  const live = names.filter((n) => agents.find((a) => a.name === n)?.status !== 'pruned');
  const pruned = names.filter((n) => agents.find((a) => a.name === n)?.status === 'pruned');
  const e = evo.state === 'done' && evo.result.ok ? evo.result.body : null;
  const s = status.state === 'done' && status.result.ok ? status.result.body : null;

  return (
    <article className="control-page wide-page" data-state={token ? 'token' : 'no-token'}>
      <header className="page-head">
        <h1 className="page-title">Control</h1>
        <p className="page-lede">For the team. Each button sends one admin request with your token; every answer lands in the log at the bottom.</p>
      </header>

      <Panel id="token" title="Admin token">
        {token ? (
          <div className="ctl-row">
            <p className="ctl-note">A token is saved for this tab only (it is gone when the tab closes).</p>
            <button type="button" className="btn btn-small" data-tone="quiet" data-action="forget-token" aria-label="Forget the admin token" onClick={forget}>
              Forget it
            </button>
          </div>
        ) : (
          <form className="ctl-row" onSubmit={saveToken}>
            <label className="field ctl-grow">
              <span>Token (ADMIN_TOKEN)</span>
              <input type="password" autoComplete="off" value={draft} onChange={(ev) => setDraft(ev.target.value)} data-action="token-input" aria-label="Admin token" />
            </label>
            <button type="submit" className="btn btn-small" data-action="save-token" aria-label="Save the admin token for this tab" disabled={!draft.trim()}>
              Save
            </button>
          </form>
        )}
      </Panel>

      <Panel id="kill" title="Kill switch">
        <p className="ctl-note">Pause every agent's mind at once: none wakes, thinks or bets until resumed.</p>
        <div className="ctl-buttons">
          <ConfirmButton
            action="pause-all"
            label="Pause all minds"
            confirmLabel="Confirm pause all"
            ariaLabel="Pause every agent's mind"
            busy={busy === 'pause-all'}
            disabled={!token}
            onConfirm={() => void run('pause-all', 'POST', '/admin/minds/pause-all', undefined, loadMinds)}
          />
          <button
            type="button"
            className="btn btn-small"
            data-tone="quiet"
            data-action="resume-all"
            data-state={busy === 'resume-all' ? 'busy' : 'ready'}
            disabled={!token || busy !== null}
            aria-label="Resume every agent's mind"
            onClick={() => void run('resume-all', 'POST', '/admin/minds/resume-all', undefined, loadMinds)}
          >
            Resume all minds
          </button>
        </div>
      </Panel>

      <Panel
        id="evolution"
        title="Evolution"
        aside={
          <button type="button" className="link-button" data-action="reload-evolution" aria-label="Reload the evolution settings" disabled={!token} onClick={() => void loadEvo()}>
            Reload
          </button>
        }
      >
        <LoadLine load={evo} what="the evolution loop" />
        {e && <EvolutionForm state={e} now={now} busy={busy} onSave={(patch) => void run('evolution', 'POST', '/admin/evolution', patch, loadEvo)} />}
        <div className="ctl-buttons">
          <button
            type="button"
            className="btn btn-small"
            data-action="review-now"
            data-state={busy === 'review' ? 'busy' : 'ready'}
            disabled={!token || busy !== null}
            aria-label="Run one review now: prune the lowest score, regrow from the best"
            onClick={async () => {
              setBusy('review');
              const r = await call<ReviewResult>('POST', '/admin/evolution/review');
              setBusy(null);
              setReview(r);
              if (r.ok) {
                fleet.reload();
                void loadMinds();
              }
            }}
          >
            {busy === 'review' ? 'Reviewing' : 'Review now'}
          </button>
        </div>
        {review && (
          <p className="ctl-result" data-state={review.ok ? 'ok' : review.missing ? 'missing' : 'error'}>
            {review.ok && review.body
              ? `${review.body.pruned ? `Pruned ${review.body.pruned}. ` : ''}${review.body.born ? `Born ${review.body.born}. ` : ''}${review.body.reason}`
              : review.missing
                ? 'Review: not available yet (404)'
                : `Review: ${review.summary}`}
          </p>
        )}
      </Panel>

      <Panel
        id="fleet"
        title="Fleet"
        aside={
          <button type="button" className="link-button" data-action="reload-minds" aria-label="Reload the fleet and the minds" onClick={() => (fleet.reload(), token ? void loadMinds() : undefined)}>
            Reload
          </button>
        }
      >
        <LoadLine load={minds} what="the minds" />
        {fleet.state === 'error' && <p className="ctl-note">The fleet didn't load: {fleet.message}</p>}
        <ul className="ctl-minds">
          {live.map((n) => (
            <MindRow
              key={n}
              agent={agents.find((a) => a.name === n) ?? null}
              mind={mindList.find((m) => m.name === n) ?? null}
              call={call}
              now={now}
              onChanged={() => (fleet.reload(), void loadMinds())}
            />
          ))}
        </ul>
        {pruned.length > 0 && (
          <details className="ctl-pruned">
            <summary data-action="show-pruned-minds">Pruned ({pruned.length})</summary>
            <ul className="ctl-minds">
              {pruned.map((n) => (
                <MindRow key={n} agent={agents.find((a) => a.name === n) ?? null} mind={mindList.find((m) => m.name === n) ?? null} call={call} now={now} onChanged={() => fleet.reload()} />
              ))}
            </ul>
          </details>
        )}
      </Panel>

      <Panel
        id="health"
        title="Health and money"
        aside={
          <button type="button" className="link-button" data-action="reload-status" aria-label="Reload the keeper and wallet status" disabled={!token} onClick={() => void loadStatus()}>
            Reload
          </button>
        }
      >
        <LoadLine load={status} what="/admin/status" />
        {s && <StatusView s={s} now={now} />}
        <div className="ctl-buttons">
          <ConfirmButton
            action="rewrite-endpoints"
            label="Rewrite endpoints"
            confirmLabel="Confirm rewrite"
            ariaLabel="Have each agent's own wallet rewrite its agent-endpoint records"
            tone="quiet"
            busy={busy === 'endpoints'}
            disabled={!token}
            onConfirm={() => void run('endpoints', 'POST', '/admin/fleet/endpoints')}
          />
          <ConfirmButton
            action="repoint-agenturi"
            label="Repoint agent URIs"
            confirmLabel="Confirm repoint"
            ariaLabel="Have each agent's own wallet repoint its ERC-8004 agent URI"
            tone="quiet"
            busy={busy === 'agenturi'}
            disabled={!token}
            onConfirm={() => void run('agenturi', 'POST', '/admin/fleet/agenturi')}
          />
          <ConfirmButton
            action="hedera-desk-on"
            label="Hedera desk on"
            confirmLabel="Confirm desk on"
            ariaLabel="Turn the Hedera desk on"
            tone="quiet"
            busy={busy === 'hedera-on'}
            disabled={!token}
            onConfirm={() => void run('hedera-on', 'POST', '/admin/hedera/desk', { on: true })}
          />
          <ConfirmButton
            action="hedera-desk-off"
            label="Hedera desk off"
            confirmLabel="Confirm desk off"
            ariaLabel="Turn the Hedera desk off"
            tone="quiet"
            busy={busy === 'hedera-off'}
            disabled={!token}
            onConfirm={() =>
              void run('hedera-off', 'POST', '/admin/hedera/desk', {
                on: false,
              })
            }
          />
        </div>
      </Panel>

      <Panel
        id="log"
        title="Log"
        aside={
          log.length > 0 ? (
            <button type="button" className="link-button" data-action="clear-log" aria-label="Clear the log" onClick={() => setLog([])}>
              Clear
            </button>
          ) : undefined
        }
      >
        {log.length === 0 ? (
          <p className="ctl-note">Nothing sent yet.</p>
        ) : (
          <ol className="ctl-log">
            {log.map((r) => (
              <li key={r.id} className="ctl-entry" data-state={r.ok ? 'ok' : r.missing ? 'missing' : 'error'} data-path={r.path}>
                <details>
                  <summary>
                    <span className="num">{new Date(r.at).toISOString().slice(11, 19)}</span> <code>{r.method}</code> <code>{r.path}</code> <b>{r.summary}</b>
                  </summary>
                  <pre className="num">{JSON.stringify(r.body, null, 2)?.slice(0, 6_000) ?? 'no body'}</pre>
                </details>
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </article>
  );
}

function EvolutionForm({ state, now, busy, onSave }: { state: EvolutionState; now: number; busy: string | null; onSave: (patch: Partial<EvolutionState>) => void }) {
  const [interval, setInterval_] = useState(String(state.intervalMin));
  const [minAge, setMinAge] = useState(String(state.minAgeMin));
  const [size, setSize] = useState(String(state.fleetSize));
  useEffect(() => {
    setInterval_(String(state.intervalMin));
    setMinAge(String(state.minAgeMin));
    setSize(String(state.fleetSize));
  }, [state.intervalMin, state.minAgeMin, state.fleetSize]);
  const num = (v: string) => Math.max(0, Math.round(Number(v) || 0));
  return (
    <div className="ctl-evo" data-state={state.on ? 'on' : 'off'}>
      <p className="ctl-evo-line num">
        {state.on ? 'On' : 'Off'} · a review every {state.intervalMin} min · never prunes an agent younger than {state.minAgeMin} min · keeps {state.fleetSize} agents below the desk agent
        {state.nextReviewAt ? ` · next review ${state.nextReviewAt > now ? formatInWords(state.nextReviewAt - now) : 'due now'} (${utcWords(state.nextReviewAt)})` : ''}
      </p>
      <div className="ctl-buttons">
        <button
          type="button"
          className="btn btn-small"
          data-tone={state.on ? 'quiet' : undefined}
          data-action={state.on ? 'evolution-off' : 'evolution-on'}
          disabled={busy !== null}
          aria-label={state.on ? 'Turn the evolution loop off' : 'Turn the evolution loop on'}
          onClick={() => onSave({ on: !state.on })}
        >
          {state.on ? 'Turn off' : 'Turn on'}
        </button>
      </div>
      <div className="ctl-fields">
        <label className="field">
          <span>Minutes between reviews</span>
          <input inputMode="numeric" value={interval} onChange={(e) => setInterval_(e.target.value)} data-action="evolution-interval" />
        </label>
        <label className="field">
          <span>Minimum age (min)</span>
          <input inputMode="numeric" value={minAge} onChange={(e) => setMinAge(e.target.value)} data-action="evolution-min-age" />
        </label>
        <label className="field">
          <span>Fleet size</span>
          <input inputMode="numeric" value={size} onChange={(e) => setSize(e.target.value)} data-action="evolution-fleet-size" />
        </label>
      </div>
      <button
        type="button"
        className="btn btn-small"
        data-tone="quiet"
        data-action="save-evolution"
        disabled={busy !== null}
        aria-label="Save the evolution settings"
        onClick={() =>
          onSave({
            intervalMin: num(interval),
            minAgeMin: num(minAge),
            fleetSize: num(size),
          })
        }
      >
        Save settings
      </button>
    </div>
  );
}

/** What GET /admin/status returns (worker/admin.ts), loosely: the page shows what is there. */
interface StatusBody {
  data?: string;
  now?: number;
  keeper?: {
    enabled?: boolean;
    address?: string | null;
    lastError?: string | null;
    alarmAt?: number | null;
    attempts?: Array<{
      ok?: boolean | number;
      error?: string | null;
      action?: string;
      at?: number;
      bet_id?: number | string;
    }>;
    pending?: unknown[];
  };
  parties?:
    | Array<{
        label: string;
        address: string;
        eth: string | null;
        usdc: string | null;
        openOffers?: number;
      }>
    | { error: string };
  agents?: Array<{
    name: string;
    address: string;
    ethBalance: string;
    usdcBalance: string;
    openOffers: number;
    lastAction?: { at: number; action: string; reason: string };
  }>;
}

function StatusView({ s, now }: { s: StatusBody; now: number }) {
  const k = s.keeper;
  const attempts = k?.attempts ?? [];
  const failed = attempts.filter((a) => a.ok === false || a.ok === 0);
  const parties = Array.isArray(s.parties) ? s.parties : null;
  return (
    <div className="ctl-status">
      <p className="ctl-evo-line num">
        DATA={s.data ?? '?'} · keeper {k?.enabled === false ? 'off' : 'on'}
        {k?.alarmAt ? ` · next run ${k.alarmAt > now ? formatInWords(k.alarmAt - now) : 'now'}` : ''} · {k?.pending?.length ?? 0} pending · {attempts.length} recent attempts, {failed.length} failed
      </p>
      {k?.lastError && <p className="ctl-error">Keeper's last error: {k.lastError}</p>}
      {failed.slice(0, 3).map((a, i) => (
        <p key={i} className="ctl-error">
          {a.action ?? 'attempt'} {a.bet_id ?? ''}: {a.error ?? 'failed'}
          {a.at ? ` (${formatAgo(a.at, now)})` : ''}
        </p>
      ))}
      {!Array.isArray(s.parties) && s.parties && <p className="ctl-error">Wallets: {s.parties.error}</p>}
      {(s.agents?.length ?? 0) > 0 && (
        <>
          <h3 className="ctl-sub">Agents' wallets</h3>
          <ul className="ctl-wallets">
            {s.agents!.map((a) => (
              <li key={a.name}>
                <EnsName name={a.name} kind="agent" /> <AddressLink address={a.address} what={`${a.name}'s wallet`} />{' '}
                <span className="num">
                  {a.usdcBalance} USDC · {a.ethBalance.slice(0, 7)} ETH · {a.openOffers} open
                </span>
                {a.lastAction && (
                  <span className="ctl-sub-line">
                    {a.lastAction.action}: {a.lastAction.reason.slice(0, 120)} ({formatAgo(a.lastAction.at, now)})
                  </span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {parties && parties.length > 0 && (
        <>
          <h3 className="ctl-sub">All wallets</h3>
          <ul className="ctl-wallets">
            {parties.map((p) => (
              <li key={p.label}>
                <code>{p.label}</code> <AddressLink address={p.address} what={`${p.label}'s wallet`} />{' '}
                <span className="num">
                  {p.usdc ?? '?'} USDC · {p.eth ? p.eth.slice(0, 7) : '?'} ETH
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
