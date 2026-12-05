// /hedera: the formula versus the AI agent, on Hedera testnet (D46).
// This page has no server behind it. It reads the agents' public log (a Hedera Consensus Service
// topic) straight from Hedera's mirror node and rebuilds the state with the same code the agents use
// (core/hedera.ts), so what is shown here is exactly what the agents acted on.

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  HEDERA,
  LIMITS,
  betResult,
  claimText,
  decodeTopicMessages,
  formatLevel,
  hashscanAccount,
  hashscanMessage,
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
import { formatUsd } from '../../core/money';
import { announce } from '../components/Announcer';
import { formatAgo, formatLeft, useNow } from '../lib/time';
import '../hedera.css';

const POLL = 4_000;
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
      return now - d.at <= LIMITS.approvalWait + 20 ? { k: 'waiting', text: 'Waiting for a person' } : { k: 'lapsed', text: 'Nobody approved it' };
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
        {s.halted ? 'The owner has stopped the agent. It sends nothing until resumed.' : 'Kill switch is off. The owner can stop the agent with one message.'}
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

function Decision({ d, s, now }: { d: DecisionState; s: HederaState; now: number }) {
  const [open, setOpen] = useState(false);
  const fate = fateOf(d, s, now);
  const failed = d.checks.filter((c) => !c.ok);
  const cmd = `pnpm hedera:approve ${d.id}`;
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
        <div className="hd-approve">
          <p className="small">
            Above {usd(LIMITS.approvalAbove)}, so a person decides. <span className="num">{formatLeft((d.at + LIMITS.approvalWait - now) * 1000)}</span> left. The owner runs:
          </p>
          <div className="hd-cmd">
            <code>{cmd}</code>
            <button
              type="button"
              className="btn"
              data-action="copy-approve-command"
              aria-label={`Copy the command that approves decision ${d.id}`}
              onClick={() => {
                void navigator.clipboard
                  ?.writeText(cmd)
                  .then(() => announce(`Copied: ${cmd}`))
                  .catch(() => announce('Could not copy. Select the command and copy it by hand.', 'error'));
              }}
            >
              Copy
            </button>
          </div>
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
              {d.seen.headlines} headline{d.seen.headlines === 1 ? '' : 's'}, model {d.model}
            </span>
          </li>
        </ul>
      ) : null}
    </li>
  );
}

function BetRow({ b, now }: { b: BetState; now: number }) {
  const ai = betResult(b, 'aiAgent');
  const state = !b.outcome ? (b.deadline > now ? 'live' : 'settling') : b.outcome;
  const yes = NAME[b.offerer];
  const no = NAME[b.taker];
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
          {b.outcome === 'refund' ? 'Both got their stake back.' : `The AI agent ${ai > 0 ? `won ${usd(ai)}` : `lost ${usd(ai)}`}.`}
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
  const model = s.decisions.at(-1)?.model;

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
            {topic.load === 'loading' ? 'Loading' : active ? 'Agents active' : 'Agents quiet'}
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
              {decisions.slice(0, shown).map((d) => (
                <Decision key={d.id} d={d} s={s} now={now} />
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
          <Limits s={s} now={now} />

          <section className="panel" aria-labelledby="hd-offers-h">
            <h2 id="hd-offers-h">Open offers</h2>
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
                  <BetRow key={b.bet} b={b} now={now} />
                ))}
              </ul>
            ) : (
              <p className="muted small">No bets yet.</p>
            )}
          </section>

          <section className="panel hd-how" aria-labelledby="hd-how-h">
            <h2 id="hd-how-h">How one turn goes</h2>
            <ol>
              <li>The AI agent reads live Chainlink prices on Hedera, the formula's open offers, its own results and the latest news headlines.</li>
              <li>The model picks one: take an offer, make its own, or pass. It gives a reason.</li>
              <li>Code checks the pick against the limits. A bet above {usd(LIMITS.approvalAbove)} waits for a person.</li>
              <li>The decision and every check go onto Hedera's public log. Only then is the transaction sent.</li>
              <li>At the deadline the contract reads the Chainlink price itself and pays the winner.</li>
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
