// The AI agent's judgment, measured in public (D88), and its data bought over x402 (D86).
// Pure: no I/O. The server (prompt, /api/hedera/scorecard) and the /hedera page both build these from the
// same topic with `replay`, so the scorecard a judge sees is the one the agent is shown.
import {
  LIMITS,
  betResult,
  checkGuardrails,
  type Asset,
  type BetState,
  type DecisionState,
  type GuardInput,
  type HederaState,
  type KindName,
  type Role,
} from './hedera';

// ---- x402 ---------------------------------------------------------------------------------------

/** x402 settings shared by the Worker and the page (D86). */
export const X402 = {
  network: 'hedera:testnet',
  facilitator: 'https://x402.org/facilitator',
  /** The facilitator's account, which pays the network fee for every payment (its /supported, 6 December). */
  feePayer: '0.0.9185802',
  /** 0.01 HBAR, in tinybars (1 HBAR = 100,000,000 tinybars). */
  priceTinybars: 1_000_000,
  maxTimeoutSeconds: 120,
  /** The paid route, relative to the app. */
  path: '/api/hedera/x402/fair-odds',
} as const;

export const TINYBARS_PER_HBAR = 100_000_000;
/** "0.01 HBAR". */
export const formatHbar = (tinybars: number) => `${(tinybars / TINYBARS_PER_HBAR).toLocaleString('en-US', { maximumFractionDigits: 8 })} HBAR`;

/** "0.0.9185802@1796571304.645932773" → "0.0.9185802-1796571304-645932773", the form HashScan and the mirror node use. */
export const mirrorTxId = (id: string) => id.replace('@', '-').replace(/\.(\d+)$/, '-$1');

/** What the formula sells: its fair chance for one offer's claim, and what it measured to get there. */
export interface FairOdds {
  offer: number;
  claim: string;
  asset: Asset;
  kind: KindName;
  line: number;
  deadline: number;
  /** The formula's chance out of 100 that the claim comes true. */
  chance: number;
  /** The Chainlink price it started from, and its age in seconds. */
  price: number;
  priceAge: number;
  /** A typical move between Chainlink updates, as a share of the price (0.0012 = 0.12 of a cent per dollar). */
  swing: number;
  /** SaucerSwap's HBAR price in dollars, when it could be read (a model input only, D88). */
  saucerHbar: number | null;
  at: number;
}

export interface OfferCandidate {
  offer: number;
  deadline: number;
  expires: number;
  /** What a taker may still put in, in base units. */
  takerLeft: bigint;
  /** Age of the Chainlink price for the offer's asset, in seconds. */
  priceAge: number;
}

/**
 * The offers worth paying 0.01 HBAR to price (D86): only those the AI agent could take inside its limits
 * right now, checked with the same guardrails a real bet must pass, at the largest stake it could put in.
 * Soonest-closing first. With nothing inside the limits it buys nothing.
 */
export function offersWorthBuying<C extends OfferCandidate>(cands: C[], g: Omit<GuardInput, 'action' | 'stake' | 'secondsToDeadline' | 'formulaEdge' | 'priceAge'>, now: number): C[] {
  return cands
    .filter((c) => c.expires > now + 20 && c.takerLeft > 0n)
    .filter((c) => {
      const stake = Math.min(Number(c.takerLeft), LIMITS.maxStake, Math.max(0, LIMITS.maxOpen - g.open), g.balance);
      if (stake < 500_000) return false;
      const r = checkGuardrails({ ...g, action: 'take', stake, secondsToDeadline: c.deadline - now, priceAge: c.priceAge, formulaEdge: null });
      return r.status !== 'blocked';
    })
    .sort((a, b) => a.expires - b.expires);
}

// ---- books --------------------------------------------------------------------------------------

export interface Books {
  /** Tinybars earned selling data, and spent buying it, as each agent logged them. */
  earned: number;
  spent: number;
  sales: number;
  purchases: number;
}

export function books(s: HederaState, role: Role): Books {
  const b: Books = { earned: 0, spent: 0, sales: 0, purchases: 0 };
  for (const p of s.payments) {
    if (p.by !== role) continue;
    if (p.side === 'earned') {
      b.earned += p.amount;
      b.sales++;
    } else {
      b.spent += p.amount;
      b.purchases++;
    }
  }
  return b;
}

// ---- approvals ----------------------------------------------------------------------------------

/** When a waiting decision lapses. Decisions written before D88 carry no `until` and waited 120 s. */
export const decisionUntil = (d: Pick<DecisionState, 'at' | 'until'>): number => d.until ?? d.at + 120;

// ---- the scorecard ------------------------------------------------------------------------------

type Claim = { asset: Asset; kind: KindName; line: number; deadline: number };

/**
 * Did a claim come true? Known once any bet on the same asset with the same deadline has settled, since
 * they all settle on the same Chainlink price. Null while unknown, or when the price sat exactly on the line.
 */
export function claimHeld(s: HederaState, c: Claim, settled?: BetState[]): boolean | null {
  const same = (settled ?? [...s.bets.values()]).find((b) => b.asset === c.asset && b.deadline === c.deadline && b.outcome && b.outcome !== 'refund' && b.price);
  if (!same || same.price === undefined) return null;
  if (same.price === c.line) return null;
  return c.kind === 'above' ? same.price > c.line : same.price < c.line;
}

export interface CalibrationBucket {
  /** Stated chances from `from` up to (not including) `to`, out of 100; the last bucket includes 100. */
  from: number;
  to: number;
  n: number;
  /** The average chance it stated, out of 100, and how many of those claims came true. */
  said: number;
  held: number;
}

export interface Scorecard {
  /** Decisions that stated a chance, and how many of those claims have an answer yet. */
  stated: number;
  resolved: number;
  buckets: CalibrationBucket[];
  /**
   * The mean squared gap between stated chance and outcome (0 is perfect, 0.25 is a coin flip's score),
   * for the AI agent and, on the same claims, for the formula's number it bought.
   */
  brier: number | null;
  formulaBrier: number | null;
  /** Claims where it also had the formula's bought number. */
  compared: number;
  /** Its own bets, and its money result against the formula. */
  bets: number;
  won: number;
  lost: number;
  result: number;
  /**
   * Passes on offers whose answer is now known (each offer counted once, at its last pass): what taking
   * the whole offer would have made. `saved` sums the losses avoided, `missed` the wins given up.
   */
  passes: number;
  saved: number;
  missed: number;
  lessons: number;
}

const BUCKETS = [0, 20, 40, 60, 80] as const;

export function scorecard(s: HederaState, now = Math.floor(Date.now() / 1000)): Scorecard {
  const settled = [...s.bets.values()].filter((b) => b.outcome);
  const buckets: CalibrationBucket[] = BUCKETS.map((from, i) => ({ from, to: BUCKETS[i + 1] ?? 100, n: 0, said: 0, held: 0 }));
  let stated = 0;
  let resolved = 0;
  let sq = 0;
  let fsq = 0;
  let compared = 0;
  const lastPass = new Map<number, DecisionState>();
  for (const d of s.decisions) {
    if (d.chance === undefined || !d.asset || !d.kind || d.line === undefined || !d.deadline) continue;
    stated++;
    if (d.action === 'pass' && d.offer !== undefined) lastPass.set(d.offer, d);
    if (d.deadline > now) continue;
    const held = claimHeld(s, d as Claim & DecisionState, settled);
    if (held === null) continue;
    resolved++;
    const p = Math.min(100, Math.max(0, d.chance));
    const bucket = buckets.find((b) => p >= b.from && (p < b.to || b.to === 100))!;
    bucket.n++;
    bucket.said += p;
    bucket.held += held ? 1 : 0;
    sq += (p / 100 - (held ? 1 : 0)) ** 2;
    if (d.seen.fair !== undefined) {
      compared++;
      fsq += (d.seen.fair / 100 - (held ? 1 : 0)) ** 2;
    }
  }
  for (const b of buckets) if (b.n) b.said = Math.round(b.said / b.n);

  let passes = 0;
  let saved = 0;
  let missed = 0;
  for (const d of lastPass.values()) {
    const o = d.offer === undefined ? undefined : s.offers.get(d.offer);
    if (!o || o.deadline > now) continue;
    // Something else happened after the pass (it took this offer later): not a pass in the end.
    if (s.decisions.some((x) => x.action === 'take' && x.offer === d.offer && x.tx)) continue;
    const held = claimHeld(s, o, settled);
    if (held === null) continue;
    passes++;
    // Taking all of it: put in `want`, win the offerer's `stake` (less the 1% fee) when the claim fails.
    const fee = Math.floor((o.stake + o.want) / 100);
    if (held) saved += o.want;
    else missed += o.stake - fee;
  }

  let won = 0;
  let lost = 0;
  let result = 0;
  let bets = 0;
  for (const b of settled) {
    if (b.offerer !== 'aiAgent' && b.taker !== 'aiAgent') continue;
    bets++;
    const r = betResult(b, 'aiAgent');
    result += r;
    if (r > 0) won++;
    if (r < 0) lost++;
  }

  return {
    stated,
    resolved,
    buckets,
    brier: resolved ? Math.round((sq / resolved) * 1000) / 1000 : null,
    formulaBrier: compared ? Math.round((fsq / compared) * 1000) / 1000 : null,
    compared,
    bets,
    won,
    lost,
    result,
    passes,
    saved,
    missed,
    lessons: s.lessons.length,
  };
}

// ---- lessons ------------------------------------------------------------------------------------

/** The decision behind one of the AI agent's bets: the take that made it, or the post whose offer was taken. */
export function decisionOfBet(s: HederaState, b: BetState): DecisionState | undefined {
  if (b.decision) return s.decisions.find((d) => d.id === b.decision);
  if (b.offerer === 'aiAgent') return s.decisions.find((d) => d.action === 'post' && d.offer === b.offer && d.tx);
  return undefined;
}

/**
 * The AI agent's settled bets that still need a lesson, oldest first. Only bets whose decision stated a
 * chance (made after D88), so the old backlog isn't lessoned all at once.
 */
export function betsNeedingLessons(s: HederaState, done: ReadonlySet<number> = new Set()): { bet: BetState; decision: DecisionState }[] {
  const have = new Set(s.lessons.map((l) => l.bet));
  const out: { bet: BetState; decision: DecisionState }[] = [];
  for (const b of s.bets.values()) {
    if (!b.outcome || b.outcome === 'refund' || have.has(b.bet) || done.has(b.bet)) continue;
    if (b.offerer !== 'aiAgent' && b.taker !== 'aiAgent') continue;
    const d = decisionOfBet(s, b);
    if (d?.chance === undefined) continue;
    out.push({ bet: b, decision: d });
  }
  return out.sort((a, b) => a.bet.bet - b.bet.bet);
}

/** The scorecard in plain words, for the model's prompt and for people. Chances in "N in 100", never percent. */
export function scorecardText(c: Scorecard): string[] {
  const out: string[] = [];
  if (!c.resolved) {
    out.push(`Calibration: ${c.stated} stated chances so far, none with a known answer yet.`);
  } else {
    out.push(`Calibration over ${c.resolved} claims with a known answer (when you said about N in 100, how often the claim came true):`);
    for (const b of c.buckets) if (b.n) out.push(`  - said ${b.from} to ${b.to} in 100 (about ${b.said} on average): came true ${b.held} times out of ${b.n}`);
    if (c.brier !== null) {
      out.push(
        `  Score (0 is perfect, 0.25 is guessing): yours ${c.brier}${c.formulaBrier !== null ? `; the formula's on the ${c.compared} claims where you bought its number, ${c.formulaBrier}` : ''}.`,
      );
    }
  }
  if (c.passes) out.push(`Passes with a known answer: ${c.passes}. Taking them all would have lost $${(c.saved / 1e6).toFixed(2)} and won $${(c.missed / 1e6).toFixed(2)}.`);
  return out;
}
