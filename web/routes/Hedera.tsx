// /hedera: the formula versus the AI agent, on Hedera testnet (D46, D58).
// The bets and decisions come straight from the agents' public log (a Hedera Consensus Service topic)
// on Hedera's mirror node, rebuilt with the same code the agents use (core/hedera.ts), so what is shown
// here is exactly what the agents acted on. Our server, which runs both agents, adds only how they are
// doing (last turn, fuel) and the owner's buttons: approve, say no, stop, restart.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  HEDERA,
  LIMITS,
  betResult,
  claimText,
  decodeTopicMessages,
  formatLevel,
  hashscanAccount,
  hashscanAddress,
  hashscanMessage,
  hashscanSchedule,
  hashscanTopic,
  hashscanTx,
  moneyLine,
  replay,
  standing,
  topicMessagesUrl,
  type BetState,
  type DecisionState,
  type HederaState,
  type MirrorMessage,
  type OfferState,
  type Role,
} from '../../core/hedera';
import { decisionUntil } from '../../core/hedera-judgment';
import { HEDERA_AGENTS, hashscanContract, hederaEnsExplorer, hederaRegistrationUrl, registeredOf } from '../../core/hedera-identity';
import { formatUsd } from '../../core/money';
import { announce } from '../components/Announcer';
import { HederaBet } from '../components/HederaBet';
import { useSession } from '../lib/session';
import { formatAgo, formatLeft, useNow } from '../lib/time';
import '../hedera.css';
import { JudgmentPanels, PaidLine, WaitingBanner } from './HederaJudgment';

const POLL = 4_000;
const DESK_POLL = 5_000;
const PASS_KEY = 'hedera-owner-pass';
const PAGE = 100;
const SHOW = 25;

type Page = { messages: MirrorMessage[]; links?: { next?: string | null } };

async function getPage(url: string): Promise<Page> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Hedera's mirror node answered ${r.status}`);
  return (await r.json()) as Page;
}

type Topic = { load: 'loading' | 'ready' | 'error'; state: HederaState; messages: number; lastAt: number; error?: string };

/** The whole topic, kept up to date. The first read fetches pages side by side; after that, only what is new. */
function useTopic(): Topic {
  const raw = useRef<MirrorMessage[]>([]);
  const [topic, setTopic] = useState<Topic>({ load: 'loading', state: replay([]), messages: 0, lastAt: 0 });

  useEffect(() => {
    if (!HEDERA.topic) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const add = (msgs: MirrorMessage[]) => {
      for (const m of msgs) {
        if (m.sequence_number > (raw.current.at(-1)?.sequence_number ?? 0)) raw.current.push(m);
      }
    };

    const read = async () => {
      if (raw.current.length === 0) {
        // Sequence numbers run 1, 2, 3... with no gaps, so every page's start is known up front.
        const newest = await getPage(`${HEDERA.mirror}/topics/${HEDERA.topic}/messages?order=desc&limit=1`);
        const top = newest.messages[0]?.sequence_number ?? 0;
        const starts = Array.from({ length: Math.ceil(top / PAGE) }, (_, i) => i * PAGE);
        const pages: Page[] = [];
        for (let i = 0; i < starts.length; i += 6) {
          pages.push(...(await Promise.all(starts.slice(i, i + 6).map((s) => getPage(topicMessagesUrl(s, PAGE))))));
        }
        if (stop) return;
        add(pages.flatMap((p) => p.messages).sort((a, b) => a.sequence_number - b.sequence_number));
      }
      let url: string | null = topicMessagesUrl(raw.current.at(-1)?.sequence_number ?? 0, PAGE);
      while (url && !stop) {
        const page = await getPage(url);
        add(page.messages);
        url = page.links?.next ? new URL(page.links.next, HEDERA.mirror).toString() : null;
      }
    };

    const tick = async () => {
      if (document.visibilityState !== 'hidden') {
        try {
          await read();
          if (stop) return;
          const entries = decodeTopicMessages(raw.current);
          setTopic({ load: 'ready', state: replay(entries), messages: raw.current.length, lastAt: entries.at(-1)?.at ?? 0 });
        } catch (e) {
          if (stop) return;
          // Keep showing what we have; say so only when there is nothing to show.
          setTopic((prev) => (prev.load === 'ready' ? prev : { ...prev, load: 'error', error: e instanceof Error ? e.message : String(e) }));
        }
      }
      if (!stop) timer = setTimeout(tick, POLL);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, []);

  return topic;
}

// ---- the server that runs the agents ---------------------------------------------------------

/** What GET /api/hedera/desk returns (worker/durable/hedera.ts DeskStatus, plus `owner`). */
interface DeskAgent {
  lastTurn: number | null;
  lastError: string | null;
  hbar: number | null;
}
interface Desk {
  on: boolean;
  missing: string[];
  halted: boolean;
  model: string;
  quoter: DeskAgent & { lowFuel: boolean; hoursLeft: number | null };
  aiAgent: DeskAgent;
  waiting: { id: string; until: number } | null;
  lines: Array<{ at: number; who: string; text: string }>;
  /** Whether this browser may press the owner's buttons. */
  owner: boolean;
}

type OwnerAction = 'approve' | 'deny' | 'halt' | 'resume';

// Browser storage can be missing or throw (private windows, blocked storage): the page works without it.
function readPass(): string | null {
  try {
    return localStorage.getItem(PASS_KEY);
  } catch {
    return null;
  }
}
function writePass(pass: string | null) {
  try {
    if (pass) localStorage.setItem(PASS_KEY, pass);
    else localStorage.removeItem(PASS_KEY);
  } catch {
    // the pass then lasts only until the page is closed
  }
}

/**
 * The owner's private link is /hedera#owner=<pass>. The pass is kept in this browser and taken out of
 * the address bar at once, so it doesn't end up in a screenshot or a shared link.
 */
function usePass(): [string | null, (p: string | null) => void] {
  const [pass, setPass] = useState<string | null>(() => {
    const m = /^#owner=([A-Za-z0-9_-]{16,128})$/.exec(window.location.hash);
    if (!m) return readPass();
    writePass(m[1]!);
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    return m[1]!;
  });
  return [
    pass,
    (p) => {
      writePass(p);
      setPass(p);
    },
  ];
}

const authHeaders = (pass: string | null): HeadersInit => (pass ? { authorization: `Bearer ${pass}` } : {});

function useDesk(pass: string | null): { desk: Desk | null; reload: () => void } {
  const [desk, setDesk] = useState<Desk | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (document.visibilityState !== 'hidden') {
        try {
          const r = await fetch('/api/hedera/desk', { credentials: 'same-origin', headers: authHeaders(pass) });
          if (r.ok && !stop) setDesk((await r.json()) as Desk);
        } catch {
          // keep the last reading; the log below still updates from Hedera directly
        }
      }
      if (!stop) timer = setTimeout(tick, DESK_POLL);
    };
    void tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [pass, n]);
  return { desk, reload: () => setN((x) => x + 1) };
}

const DONE: Record<OwnerAction, string> = {
  approve: 'Approved. The AI agent sends the bet within a few seconds.',
  deny: 'Said no. The AI agent drops the bet.',
  halt: 'Stopped. The AI agent sends nothing until you restart it.',
  resume: 'Restarted. The AI agent takes its next turn within a minute.',
};

/** Press one of the owner's buttons. Returns true when it was written to Hedera. */
async function ownerAct(pass: string | null, action: OwnerAction, id?: string): Promise<boolean> {
  try {
    const r = await fetch(`/api/hedera/owner/${action}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', ...authHeaders(pass) },
      body: JSON.stringify(id ? { id } : {}),
    });
    const body = (await r.json().catch(() => null)) as { error?: string; seq?: number } | null;
    if (!r.ok) {
      announce(`Did not go through: ${body?.error ?? `the server answered ${r.status}`}`, 'error');
      return false;
    }
    announce(`${DONE[action]}${body?.seq ? ` Written to Hedera as message ${body.seq}.` : ''}`);
    return true;
  } catch {
    announce('Did not go through: the server could not be reached. Try again.', 'error');
    return false;
  }
}

/** One owner button: disabled while its message is on the way, `data-state` says which. */
function OwnerButton({
  action,
  id,
  pass,
  onDone,
  label,
  tone,
  children,
}: {
  action: OwnerAction;
  id?: string;
  pass: string | null;
  onDone: () => void;
  label: string;
  tone?: 'yes' | 'danger';
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="btn"
      {...(tone ? { 'data-tone': tone } : {})}
      data-action={`hedera-${action}`}
      data-state={busy ? 'busy' : 'ready'}
      aria-label={label}
      aria-busy={busy}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void ownerAct(pass, action, id).then(() => {
          setBusy(false);
          onDone();
        });
      }}
    >
      {busy ? 'Writing to Hedera…' : children}
    </button>
  );
}

// ---- words ------------------------------------------------------------------------------------

const NAME: Record<Role | 'unknown', string> = { quoter: 'The formula', aiAgent: 'The AI agent', owner: 'The owner', unknown: 'Unknown' };
const usd = (n: number) => formatUsd(BigInt(Math.round(Math.abs(n))));
const signed = (n: number) => `${n < 0 ? '−' : n > 0 ? '+' : ''}${usd(n)}`;
const clock = (unix: number) => `${new Date(unix * 1000).toISOString().slice(11, 19)} UTC`;

type Claim = Required<Pick<DecisionState, 'asset' | 'kind' | 'line' | 'deadline'>>;
const hasClaim = (d: DecisionState): d is DecisionState & Claim => !!d.asset && !!d.kind && d.line !== undefined && !!d.deadline;

function decisionTitle(d: DecisionState): string {
  if (d.action === 'pass') return 'Passes: no bet this turn';
  if (!hasClaim(d)) return d.action === 'take' ? `Wants to take offer ${d.offer ?? '?'}` : 'Wants to make an offer';
  return d.action === 'take' ? `Says no to "${claimText(d)}"` : `Offers "${claimText(d)}"`;
}

type Fate =
  | { k: 'passed' | 'blocked' | 'waiting' | 'lapsed' | 'denied' | 'failed' | 'sending' | 'posted' | 'live' | 'settling' | 'won' | 'lost' | 'refunded'; text: string; bet?: BetState };

/** What became of a decision, in a few words. `now` in unix seconds. */
function fateOf(d: DecisionState, s: HederaState, now: number): Fate {
  if (d.action === 'pass') return { k: 'passed', text: 'Passed' };
  if (d.status === 'blocked') return { k: 'blocked', text: 'Blocked by a limit' };
  if (d.error) {
    if (d.approval === false) return { k: 'denied', text: 'A person said no' };
    if (d.status === 'needs_approval' && d.approval === undefined) return { k: 'lapsed', text: 'Nobody approved it' };
    return { k: 'failed', text: 'Did not go through' };
  }
  if (!d.tx) {
    if (d.status === 'needs_approval' && d.approval === undefined) {
      return now <= decisionUntil(d) + 20 ? { k: 'waiting', text: 'Waiting for a person' } : { k: 'lapsed', text: 'Nobody approved it' };
    }
    return now - d.at < 90 ? { k: 'sending', text: 'Sending' } : { k: 'failed', text: 'Not sent' };
  }
  const bet = d.action === 'take' ? (d.bet === undefined ? undefined : s.bets.get(d.bet)) : [...s.bets.values()].find((b) => b.offer === d.offer);
  if (!bet) return { k: 'posted', text: d.action === 'post' ? 'Offer posted' : 'Sent' };
  if (!bet.outcome) return bet.deadline > now ? { k: 'live', text: 'Bet live', bet } : { k: 'settling', text: 'Settling', bet };
  const r = betResult(bet, 'aiAgent');
  if (bet.outcome === 'refund' || r === 0) return { k: 'refunded', text: 'Stakes returned', bet };
  return r > 0 ? { k: 'won', text: `Won ${usd(r)}`, bet } : { k: 'lost', text: `Lost ${usd(r)}`, bet };
}

// ---- pieces -----------------------------------------------------------------------------------

function Out({ href, children, label }: { href: string; children: React.ReactNode; label: string }) {
  return (
    <a className="hd-out" href={href} target="_blank" rel="noreferrer" aria-label={`${label} (opens HashScan)`}>
      {children} <span aria-hidden="true">↗</span>
    </a>
  );
}

function AgentCard({ role, s, now }: { role: 'quoter' | 'aiAgent'; s: HederaState; now: number }) {
  const all = standing(s, role, now);
  const account = HEDERA.agents[role].accountId;
  const tone = all.result > 0 ? 'up' : all.result < 0 ? 'down' : 'flat';
  return (
    <article className="hd-agent" data-agent={role} data-state={tone} aria-label={`${NAME[role]}: ${signed(all.result)} over ${all.won + all.lost} settled bets`}>
      <header>
        <h2>{NAME[role]}</h2>
        <Out href={hashscanAccount(account)} label={`${NAME[role]}'s Hedera account ${account}`}>
          <span className="num">{account}</span>
        </Out>
      </header>
      <p className="hd-agent-how">
        {role === 'quoter'
          ? 'No AI. It prices every bet with one formula and keeps an offer open on each asset.'
          : 'Asks an AI model what to do each minute. Code checks the answer against the limits before any money moves.'}
      </p>
      <Identity role={role} />
      <p className="hd-result num" data-state={tone}>
        {signed(all.result)}
      </p>
      <dl className="hd-stats">
        <div>
          <dt>Bets</dt>
          <dd className="num">{all.bets}</dd>
        </div>
        <div>
          <dt>Won</dt>
          <dd className="num">{all.won}</dd>
        </div>
        <div>
          <dt>Lost</dt>
          <dd className="num">{all.lost}</dd>
        </div>
        <div>
          <dt>At risk now</dt>
          <dd className="num">{usd(all.open)}</dd>
        </div>
      </dl>
    </article>
  );
}

/** D87: who the agent is on chain: its ENS name, its ERC-8004 entry on Hedera, its HCS-14 id. */
function Identity({ role }: { role: 'quoter' | 'aiAgent' }) {
  const a = HEDERA_AGENTS[role];
  const reg = registeredOf(role);
  return (
    <dl className="hd-id" data-state={reg ? 'registered' : 'unregistered'} aria-label={`${NAME[role]}'s on-chain identity`}>
      <div>
        <dt>ENS</dt>
        <dd>
          <a className="hd-out hd-ens" href={hederaEnsExplorer(a.name)} target="_blank" rel="noreferrer" aria-label={`${a.name} on the ENS explorer`}>
            {a.name} <span aria-hidden="true">↗</span>
          </a>
        </dd>
      </div>
      <div>
        <dt>ERC-8004</dt>
        <dd>
          {reg ? (
            <>
              <Out href={hashscanTx(reg.tx)} label={`${NAME[role]} registered as agent number ${reg.agentId} in the ERC-8004 registry on Hedera`}>
                <span className="num">Agent #{reg.agentId}</span>
              </Out>{' '}
              <a className="hd-out" href={hederaRegistrationUrl(a.leaf)} target="_blank" rel="noreferrer" aria-label={`${NAME[role]}'s ERC-8004 registration file`}>
                file
              </a>{' '}
              <Out href={hashscanContract()} label="The ERC-8004 identity registry on Hedera testnet">
                registry
              </Out>
            </>
          ) : (
            'not registered yet'
          )}
        </dd>
      </div>
      {reg && (
        <div>
          <dt>HCS-14</dt>
          <dd className="hd-uaid num" title={reg.uaid} data-uaid={reg.uaid}>
            {reg.uaid}
          </dd>
        </div>
      )}
    </dl>
  );
}

const ago = (ms: number | null, now: number) => (ms ? formatAgo(ms, now * 1000) : 'not yet');
const hbar = (n: number | null) => (n === null ? '…' : `${n.toFixed(n < 10 ? 1 : 0)} HBAR`);

function DeskPanel({ desk, s, now, pass, setPass, reload }: { desk: Desk | null; s: HederaState; now: number; pass: string | null; setPass: (p: string | null) => void; reload: () => void }) {
  const halted = desk ? desk.halted : s.halted;
  const state = !desk ? 'loading' : !desk.on ? 'paused' : desk.missing.length ? 'setup' : halted ? 'stopped' : 'running';
  const chip = { loading: 'Checking', paused: 'Paused', setup: 'Being set up', stopped: 'AI agent stopped', running: 'Running' }[state];
  const words = {
    loading: 'Asking our server how the agents are doing…',
    paused: 'Both agents are paused on our server. The log below still shows everything they did.',
    setup: 'Our server is still being set up to run the agents.',
    stopped: 'The formula keeps going. The AI agent sends nothing until the owner restarts it.',
    running: 'Both agents run on our server, around the clock. Nobody needs a laptop open.',
  }[state];
  const fuel = desk?.quoter.hoursLeft;
  return (
    <section className="panel hd-desk" aria-labelledby="hd-desk-h" data-state={state}>
      <h2 id="hd-desk-h">Who runs the agents</h2>
      <p className="hd-switch" data-state={state}>
        <span className="state-chip" data-state={state === 'running' ? 'live' : state === 'stopped' ? 'settling' : undefined}>
          {chip}
        </span>
        {words}
      </p>
      {desk ? (
        <ul className="hd-rules hd-desk-rows">
          <li>
            <span>The formula's last turn</span>
            <span className="num">{ago(desk.quoter.lastTurn, now)}</span>
          </li>
          <li>
            <span>The AI agent's last turn</span>
            <span className="num">{ago(desk.aiAgent.lastTurn, now)}</span>
          </li>
          {desk.quoter.hbar !== null || desk.aiAgent.hbar !== null ? (
            <li data-state={desk.quoter.lowFuel ? 'low' : 'ok'}>
              <span>Gas left (formula · AI agent)</span>
              <span className="num">
                {hbar(desk.quoter.hbar)} · {hbar(desk.aiAgent.hbar)}
              </span>
            </li>
          ) : null}
          {fuel != null ? (
            <li>
              <span>The formula's gas lasts</span>
              <span className="num">about {fuel >= 48 ? `${Math.round(fuel / 24)} days` : `${Math.round(fuel)} hours`}</span>
            </li>
          ) : null}
        </ul>
      ) : null}
      {desk?.quoter.lowFuel ? <p className="hd-block small">The formula is low on gas, so it has stopped posting new offers. It still settles bets and takes good ones.</p> : null}

      {desk?.owner ? (
        <div className="hd-owner" data-state="owner">
          <p className="small">You are the owner. Stopping the AI agent is one message on Hedera; it checks for it before every transaction.</p>
          {halted ? (
            <OwnerButton action="resume" pass={pass} onDone={reload} label="Restart the AI agent" tone="yes">
              Restart the AI agent
            </OwnerButton>
          ) : (
            <OwnerButton action="halt" pass={pass} onDone={reload} label="Stop the AI agent" tone="danger">
              Stop the AI agent
            </OwnerButton>
          )}
          {pass ? (
            <button
              type="button"
              className="link-button small"
              data-action="hedera-forget-pass"
              aria-label="Forget the owner pass on this browser"
              onClick={() => {
                setPass(null);
                announce('This browser no longer has the owner pass.', 'info');
              }}
            >
              Forget the owner pass on this browser
            </button>
          ) : null}
        </div>
      ) : (
        <p className="muted small">Only the owner can stop the AI agent or approve a big bet. Everyone sees the same log.</p>
      )}

      {desk && desk.lines.length ? (
        <details className="hd-lines">
          <summary data-action="hedera-show-server-activity" aria-label="Show what the server did lately">
            What the server did lately
          </summary>
          <ol>
            {desk.lines
              .slice(-8)
              .reverse()
              .map((l, i) => (
                <li key={`${l.at}-${i}`}>
                  <span className="muted num">{clock(Math.floor(l.at / 1000))}</span> <span>{l.who === 'quoter' ? 'Formula' : l.who === 'aiAgent' ? 'AI agent' : l.who === 'owner' ? 'Owner' : 'Server'}</span> {l.text}
                </li>
              ))}
          </ol>
        </details>
      ) : null}
    </section>
  );
}

function Meter({ label, used, max, note }: { label: string; used: number; max: number; note: string }) {
  const share = Math.min(1, Math.max(0, used / max));
  return (
    <div className="hd-meter" data-state={share >= 1 ? 'full' : share >= 0.7 ? 'near' : 'ok'}>
      <div className="hd-meter-top">
        <span>{label}</span>
        <span className="num">
          {usd(used)} of {usd(max)}
        </span>
      </div>
      <div className="hd-bar" role="img" aria-label={`${label}: ${usd(used)} of ${usd(max)}`}>
        <span style={{ width: `${share * 100}%` }} />
      </div>
      <p className="muted small">{note}</p>
    </div>
  );
}

function Limits({ s, now }: { s: HederaState; now: number }) {
  const day = standing(s, 'aiAgent', now, now - 86_400);
  return (
    <section className="panel hd-limits" aria-labelledby="hd-limits-h" data-state={s.halted ? 'stopped' : 'on'}>
      <h2 id="hd-limits-h">The AI agent's limits</h2>
      <p className="muted small">The model proposes. These rules, in code, decide whether a transaction may be sent.</p>
      <p className="hd-switch" data-state={s.halted ? 'stopped' : 'on'}>
        <span className="state-chip" data-state={s.halted ? 'settling' : 'live'}>
          {s.halted ? 'Stopped' : 'Running'}
        </span>
        {s.halted ? 'The owner has stopped the agent. It sends nothing until restarted.' : 'Kill switch is off. The owner can stop the agent with one button.'}
      </p>
      <Meter label="Money at risk" used={day.open} max={LIMITS.maxOpen} note="Over all its open bets and offers." />
      <Meter label="Lost in 24 hours" used={Math.max(0, -day.result)} max={LIMITS.dailyLossStop} note="At the limit it stops betting until the losses are a day old." />
      <ul className="hd-rules">
        <li>
          <span>One bet</span>
          <span className="num">at most {usd(LIMITS.maxStake)}</span>
        </li>
        <li>
          <span>A person must approve</span>
          <span className="num">above {usd(LIMITS.approvalAbove)}</span>
        </li>
        <li>
          <span>Time left on the bet</span>
          <span className="num">at least {LIMITS.minSecondsToDeadline} s</span>
        </li>
        <li>
          <span>Age of the Chainlink price</span>
          <span className="num">at most {Math.round(LIMITS.maxPriceAge / 60)} min</span>
        </li>
        <li>
          <span>Price against the formula</span>
          <span className="num">gives away at most {usd(-LIMITS.worstFormulaEdge * 1_000_000)} per $1</span>
        </li>
      </ul>
    </section>
  );
}

interface Owner {
  owner: boolean;
  pass: string | null;
  reload: () => void;
}

function Decision({ d, s, now, first, own }: { d: DecisionState; s: HederaState; now: number; first: boolean; own: Owner }) {
  // The newest decision opens with its checks showing: the reason, every rule and the HashScan link in one view.
  const [open, setOpen] = useState(first);
  const fate = fateOf(d, s, now);
  const failed = d.checks.filter((c) => !c.ok);
  const acted = d.action !== 'pass';
  return (
    <li className="hd-decision" data-state={fate.k} data-decision={d.id} data-action-kind={d.action}>
      <div className="hd-decision-top">
        <span className="muted small num">
          {clock(d.at)} · message {d.seq}
        </span>
        <span className="state-chip" data-state={fate.k === 'live' || fate.k === 'sending' ? 'live' : fate.k === 'won' ? 'won' : fate.k === 'waiting' || fate.k === 'settling' ? 'settling' : undefined}>
          {fate.text}
          {fate.k === 'live' && fate.bet ? <span className="num"> {formatLeft(fate.bet.deadline * 1000 - now * 1000)}</span> : null}
        </span>
      </div>
      <h3>{decisionTitle(d)}</h3>
      {acted && d.stake > 0 ? <p className="hd-money num">{moneyLine(d.stake, d.win)}</p> : null}
      <p className="hd-reason">
        {d.reason} <span className="muted small">Confidence: {d.confidence}.</span>
      </p>
      <PaidLine d={d} />
      {fate.bet?.outcome && fate.bet.price !== undefined ? (
        <p className="small muted">
          Chainlink price at the deadline: <span className="num">{formatLevel(fate.bet.asset, fate.bet.price)}</span>
        </p>
      ) : null}
      {failed.map((c) => (
        <p className="hd-block small" key={c.k}>
          Blocked by "{c.k}": {c.note}
        </p>
      ))}
      {d.error ? <p className="hd-block small">Did not go through: {d.error}</p> : null}
      {fate.k === 'waiting' ? (
        <div className="hd-approve" data-state={own.owner ? 'owner' : 'watching'}>
          <p className="small">
            Above {usd(LIMITS.approvalAbove)}, so a person decides. <span className="num">{formatLeft(Math.max(0, decisionUntil(d) - now) * 1000)}</span> left, then it is
            dropped ({LIMITS.approvalCloseBefore} s before the offer closes).
          </p>
          {own.owner ? (
            <div className="hd-approve-buttons">
              <OwnerButton action="approve" id={d.id} pass={own.pass} onDone={own.reload} label={`Approve this bet: ${d.stake ? moneyLine(d.stake, d.win) : d.id}`} tone="yes">
                Approve this bet
              </OwnerButton>
              <OwnerButton action="deny" id={d.id} pass={own.pass} onDone={own.reload} label={`Say no to this bet: ${d.stake ? moneyLine(d.stake, d.win) : d.id}`}>
                Say no
              </OwnerButton>
            </div>
          ) : (
            <p className="muted small">Waiting for the owner to approve it or say no.</p>
          )}
        </div>
      ) : null}
      <div className="hd-decision-foot">
        {d.checks.length ? (
          <button
            type="button"
            className="link-button"
            data-action="toggle-checks"
            aria-expanded={open}
            aria-controls={`checks-${d.id}`}
            aria-label={`${open ? 'Hide' : 'Show'} the ${d.checks.length} checks for decision ${d.id}`}
            onClick={() => setOpen(!open)}
          >
            {failed.length ? `${failed.length} of ${d.checks.length} checks failed` : `${d.checks.length} checks passed`} · {open ? 'hide' : 'show'}
          </button>
        ) : (
          <span className="muted small">Nothing to check: no money moves on a pass.</span>
        )}
        <span className="hd-links">
          {d.ts ? (
            <Out href={hashscanMessage(d.ts)} label={`Decision ${d.id} on Hedera's log`}>
              Decision on the log
            </Out>
          ) : null}
          {d.tx ? (
            <Out href={hashscanTx(d.tx)} label={`Transaction for decision ${d.id}`}>
              Transaction
            </Out>
          ) : null}
          {fate.bet?.settleTx ? (
            <Out href={hashscanTx(fate.bet.settleTx)} label={`Settlement of bet ${fate.bet.bet}`}>
              Settlement
            </Out>
          ) : null}
        </span>
      </div>
      {open ? (
        <ul className="hd-checks" id={`checks-${d.id}`}>
          {d.checks.map((c) => (
            <li key={c.k} data-state={c.ok ? 'ok' : 'failed'}>
              <span aria-hidden="true">{c.ok ? '✓' : '✕'}</span>
              <span>
                <span className="visually-hidden">{c.ok ? 'Passed: ' : 'Failed: '}</span>
                {c.k}
              </span>
              <span className="muted">{c.note}</span>
            </li>
          ))}
          <li className="hd-seen" data-state="ok">
            <span aria-hidden="true">·</span>
            <span>what it looked at</span>
            <span className="muted">
              {d.seen.asset && d.seen.price !== undefined ? `${d.seen.asset} at ${formatLevel(d.seen.asset, d.seen.price)}, ` : ''}
              {d.seen.saucer ? `SaucerSwap HBAR at $${d.seen.saucer.toFixed(5)}, ` : ''}
              {d.seen.headlines} headline{d.seen.headlines === 1 ? '' : 's'}, model {d.model}
            </span>
          </li>
        </ul>
      ) : null}
    </li>
  );
}

function BetRow({ b, now, me }: { b: BetState; now: number; me?: string | undefined }) {
  // Whose result to tell: the AI agent's when it is in the bet, otherwise the formula's (against an outside player).
  const ours: 'aiAgent' | 'quoter' = b.offerer === 'aiAgent' || b.taker === 'aiAgent' ? 'aiAgent' : 'quoter';
  const ai = betResult(b, ours);
  const state = !b.outcome ? (b.deadline > now ? 'live' : 'settling') : b.outcome;
  const yes = NAME[b.offerer];
  const outside = b.takerAddress ? (me && b.takerAddress.toLowerCase() === me.toLowerCase() ? 'You' : 'An outside player') : null;
  const no = outside ?? NAME[b.taker];
  return (
    <li className="hd-bet" data-state={state} data-bet={b.bet}>
      <div className="hd-bet-top">
        <strong>{claimText(b)}</strong>
        {!b.outcome ? (
          <span className="state-chip" data-state={state === 'live' ? 'live' : 'settling'}>
            {state === 'live' ? <span className="num">{formatLeft((b.deadline - now) * 1000)}</span> : 'Settling'}
          </span>
        ) : (
          <span className="state-chip" data-state="won">
            {b.outcome === 'refund' ? 'Stakes returned' : b.outcome === 'yes' ? 'It happened' : 'It did not happen'}
          </span>
        )}
      </div>
      <p className="small">
        <span className={b.offerer === 'quoter' ? 'yes' : 'no'}>{yes}</span> says yes with <span className="num">{usd(b.offererStake)}</span>.{' '}
        <span className={b.taker === 'quoter' ? 'yes' : 'no'}>{no}</span> says no with <span className="num">{usd(b.takerStake)}</span>.
      </p>
      {b.outcome ? (
        <p className="small muted">
          {b.price !== undefined ? (
            <>
              Chainlink price at the deadline: <span className="num">{formatLevel(b.asset, b.price)}</span>.{' '}
            </>
          ) : null}
          {b.outcome === 'refund' ? 'Both got their stake back.' : `${NAME[ours]} ${ai > 0 ? `won ${usd(ai)}` : `lost ${usd(ai)}`}.`}
          {b.via === 'schedule' ? ' Settled by a call Hedera scheduled, with no server involved.' : ''}
        </p>
      ) : b.settlesAt ? (
        <p className="small muted hd-scheduled" data-state="scheduled">
          Hedera settles it itself at <span className="num">{clock(b.settlesAt)}</span>, even with our server off.
        </p>
      ) : null}
      <p className="hd-links small">
        <Out href={hashscanTx(b.tx)} label={`Bet ${b.bet} start`}>
          Bet {b.bet}
        </Out>
        {b.settleTx ? (
          <Out href={hashscanTx(b.settleTx)} label={`Bet ${b.bet} settlement`}>
            Settlement
          </Out>
        ) : null}
        {b.schedule ? (
          <Out href={hashscanSchedule(b.schedule)} label={`Bet ${b.bet}'s scheduled settle call`}>
            Schedule
          </Out>
        ) : null}
        {b.takerAddress ? (
          <Out href={hashscanAddress(b.takerAddress)} label={`${outside === 'You' ? 'Your' : "The outside player's"} account`}>
            {outside === 'You' ? 'You' : 'Outside player'}
          </Out>
        ) : null}
      </p>
    </li>
  );
}

function OfferRow({ o, now }: { o: OfferState; now: number }) {
  const back = o.want > 0 ? Math.floor((o.stake * o.left) / o.want) : 0;
  return (
    <li className="hd-offer" data-offer={o.offer} data-agent={o.by}>
      <div className="hd-bet-top">
        <strong>{claimText(o)}</strong>
        <span className="muted small num">open {formatLeft((o.expires - now) * 1000)}</span>
      </div>
      <p className="small">
        <span className={o.by === 'quoter' ? 'yes' : 'no'}>{NAME[o.by]}</span> says yes. To say no: <span className="num">{moneyLine(o.left, back)}</span>
      </p>
      <HederaBet o={o} now={now} />
    </li>
  );
}

const FILTERS = [
  { key: 'all', label: 'Everything', test: (_: DecisionState) => true },
  { key: 'bets', label: 'Bets and offers', test: (d: DecisionState) => d.action !== 'pass' },
  { key: 'stopped', label: 'Stopped by a limit', test: (d: DecisionState) => d.status !== 'approved' },
] as const;

export function HederaPage() {
  const topic = useTopic();
  const { me } = useSession();
  const [pass, setPass] = usePass();
  const { desk, reload } = useDesk(pass);
  const own: Owner = { owner: !!desk?.owner, pass, reload };
  const now = Math.floor(useNow() / 1000);
  const s = topic.state;
  const [filter, setFilter] = useState<(typeof FILTERS)[number]['key']>('all');
  const [shown, setShown] = useState(SHOW);

  useEffect(() => {
    const before = document.title;
    document.title = 'The formula versus the AI agent · Hedera';
    return () => {
      document.title = before;
    };
  }, []);

  // Say new decisions and results aloud as they land (not the backlog on first load).
  const said = useRef<{ seq: number; settled: Set<number> } | null>(null);
  useEffect(() => {
    if (topic.load !== 'ready') return;
    const settled = new Set([...s.bets.values()].filter((b) => b.outcome).map((b) => b.bet));
    const prev = said.current;
    said.current = { seq: s.lastSeq, settled };
    if (!prev) return;
    const d = s.decisions.filter((x) => x.seq > prev.seq).at(-1);
    if (d) announce(`The AI agent: ${decisionTitle(d)}${d.action !== 'pass' && d.stake ? `. ${moneyLine(d.stake, d.win)}` : ''}`, 'info');
    for (const b of s.bets.values()) {
      if (!b.outcome || prev.settled.has(b.bet)) continue;
      const r = betResult(b, 'aiAgent');
      announce(`Bet ${b.bet} settled: ${claimText(b)}. ${b.outcome === 'refund' ? 'Stakes returned' : `The AI agent ${r > 0 ? `won ${usd(r)}` : `lost ${usd(r)}`}`}`);
    }
  }, [topic, s]);

  const test = FILTERS.find((f) => f.key === filter)!.test;
  const decisions = useMemo(() => [...s.decisions].reverse().filter(test), [s, test]);
  const bets = useMemo(() => [...s.bets.values()].sort((a, b) => b.bet - a.bet), [s]);
  const offers = [...s.offers.values()].filter((o) => !o.closed && o.left > 0 && o.expires > now).sort((a, b) => a.expires - b.expires);
  const active = topic.lastAt > 0 && now - topic.lastAt < 180;
  const model = s.decisions.at(-1)?.model ?? desk?.model;

  // Tell the owner once that the private link worked.
  const greeted = useRef(false);
  useEffect(() => {
    if (greeted.current || !desk || !pass) return;
    greeted.current = true;
    announce(desk.owner ? 'Owner pass saved on this browser. The owner buttons are on.' : 'That owner pass was not accepted.', desk.owner ? 'info' : 'error');
    if (!desk.owner) setPass(null);
  }, [desk, pass, setPass]);

  return (
    <div className="hd" data-state={topic.load}>
      <header className="page-head hd-head">
        <p className="eyebrow">Hedera testnet · Chainlink prices · test dollars</p>
        <h1>The formula versus the AI agent</h1>
        <p className="hd-lede">
          Two agents bet against each other on Hedera. One prices every bet with a formula. The other asks an AI model{model ? <> (<span className="num">{model}</span>)</> : null}, and its
          answer must pass a list of limits before any money moves. Each decision is written to Hedera's public log before the transaction is sent.
        </p>
        <p className="hd-meta small">
          <span className="state-chip" data-state={active ? 'live' : undefined}>
            {topic.load === 'loading' ? 'Loading' : active ? 'Agents active' : desk && !desk.on ? 'Agents paused' : 'Agents quiet'}
          </span>
          {HEDERA.topic ? (
            <Out href={hashscanTopic()} label={`The public log, topic ${HEDERA.topic}`}>
              Public log <span className="num">{HEDERA.topic}</span>
            </Out>
          ) : null}
          <span className="muted">
            <span className="num">{topic.messages}</span> messages{topic.lastAt ? `, the last ${formatAgo(topic.lastAt * 1000, now * 1000)}` : ''}
          </span>
        </p>
      </header>

      {topic.load === 'error' ? (
        <p className="empty" role="alert">
          The log could not be read: {topic.error}. This page retries every few seconds.
        </p>
      ) : null}

      <WaitingBanner s={s} now={now} own={own}>
        {(d) => <Decision key={d.id} d={d} s={s} now={now} first={false} own={own} />}
      </WaitingBanner>

      <section className="hd-duel" aria-label="The two agents">
        <AgentCard role="quoter" s={s} now={now} />
        <span className="hd-vs" aria-hidden="true">
          vs
        </span>
        <AgentCard role="aiAgent" s={s} now={now} />
      </section>

      <div className="hd-grid">
        <section className="hd-log" aria-labelledby="hd-log-h">
          <div className="hd-log-head">
            <div>
              <h2 id="hd-log-h">What the AI agent decided, and why</h2>
              <p className="muted small">Newest first. Every entry is a message on Hedera, paid for by the agent's own account.</p>
            </div>
            <div className="chips" role="group" aria-label="Which decisions to show">
              {FILTERS.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  className="chip"
                  data-action={`hedera-show-${f.key}`}
                  aria-pressed={filter === f.key}
                  aria-label={`Show ${f.label.toLowerCase()}`}
                  onClick={() => {
                    setFilter(f.key);
                    setShown(SHOW);
                    announce(`Showing ${f.label.toLowerCase()}: ${s.decisions.filter(f.test).length} decisions`, 'info');
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          {decisions.length === 0 ? (
            <p className="empty">
              {topic.load === 'loading'
                ? 'Reading the log from Hedera…'
                : filter === 'all'
                  ? 'No decisions yet. They appear here within a few seconds of the agent writing them.'
                  : 'Nothing matches. Try "Everything".'}
            </p>
          ) : (
            <ol className="hd-decisions" data-count={decisions.length}>
              {decisions.slice(0, shown).map((d, i) => (
                <Decision key={d.id} d={d} s={s} now={now} first={i === 0} own={own} />
              ))}
            </ol>
          )}
          {decisions.length > shown ? (
            <button
              type="button"
              className="btn hd-more"
              data-action="hedera-show-older"
              aria-label={`Show ${Math.min(SHOW, decisions.length - shown)} older decisions`}
              onClick={() => setShown(shown + SHOW)}
            >
              Show older decisions ({decisions.length - shown} more)
            </button>
          ) : null}
        </section>

        <aside className="hd-side">
          <DeskPanel desk={desk} s={s} now={now} pass={pass} setPass={setPass} reload={reload} />
          <Limits s={s} now={now} />
          <JudgmentPanels s={s} now={now} />

          <section className="panel" aria-labelledby="hd-offers-h">
            <h2 id="hd-offers-h">Open offers</h2>
            <p className="muted small">
              Anyone can take these: a person from their own wallet with the button, an agent with its own key through the <span className="num">hedera_*</span> MCP tools or{' '}
              <a href="/api/hedera/how-to-bet">the REST routes</a>. Free test dollars; the first 2 HBAR for gas is on us.
            </p>
            {offers.length ? (
              <ul className="hd-list">
                {offers.map((o) => (
                  <OfferRow key={o.offer} o={o} now={now} />
                ))}
              </ul>
            ) : (
              <p className="muted small">None right now. The formula posts a new one within a minute while it runs.</p>
            )}
          </section>

          <section className="panel" aria-labelledby="hd-bets-h">
            <h2 id="hd-bets-h">Bets</h2>
            {bets.length ? (
              <ul className="hd-list">
                {bets.slice(0, 12).map((b) => (
                  <BetRow key={b.bet} b={b} now={now} me={me?.address} />
                ))}
              </ul>
            ) : (
              <p className="muted small">No bets yet.</p>
            )}
          </section>

          <section className="panel hd-how" aria-labelledby="hd-how-h">
            <h2 id="hd-how-h">How one turn goes</h2>
            <ol>
              <li>
                The AI agent reads live Chainlink prices on Hedera, SaucerSwap's HBAR price, the formula's open offers, its own results, scorecard and lessons, and the latest
                news headlines.
              </li>
              <li>When an offer is inside its limits, it pays the formula 0.01 HBAR over x402 for its fair number on that offer, from its own account.</li>
              <li>The model picks one: take an offer, make its own, or pass. It gives a reason and its chance out of 100 that the claim comes true.</li>
              <li>
                Code checks the pick against the limits. A bet above {usd(LIMITS.approvalAbove)} waits for a person until {LIMITS.approvalCloseBefore} s before the offer closes.
              </li>
              <li>The decision and every check go onto Hedera's public log. Only then is the transaction sent.</li>
              <li>The formula answers within about 20 seconds: it takes the AI agent's offer if the price is good, or leaves it.</li>
              <li>At the deadline the contract reads the Chainlink price itself and pays the winner.</li>
              <li>The AI agent writes a lesson about each of its settled bets. Its scorecard checks every stated chance against what happened.</li>
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
