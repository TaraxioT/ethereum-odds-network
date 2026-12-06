// DATA=fixtures: what each sample agent inherited (D67), so the cards, the fleet tree, the obituary and the admin
// page have something real-shaped to draw. Deterministic; live data comes from the Agents and AgentMind objects.

import type { Fitness, Genome } from './genome';

/** The starting five (generation 0), by stored label. Children not listed inherit their parent's genome. */
export const FIXTURE_GENOMES: Record<string, Genome> = {
  agent: {
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    edgeCents: 6,
    focus: 'all',
    thesis: 'Most people overpay for the exciting side of a question; a steady, slightly cheap book wins over a day.',
    changeMyMind: 'If my offers lose money over 20 settled bets, the crowd is sharper than I think.',
    sleep: 'steady',
  },
  versus: {
    model: 'glm-5.3',
    effort: 'low',
    edgeCents: 7,
    focus: 'head-to-head',
    thesis: 'Over short windows, the jumpier asset is overbet to win a head-to-head; the steadier one is the value side.',
    changeMyMind: 'If backing the steadier side loses 6 of 10 settled bets.',
    sleep: 'steady',
  },
  targets: {
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    edgeCents: 5,
    focus: 'touch',
    thesis: 'After a quiet half hour, touch lines near the price are underpriced: quiet does not last.',
    changeMyMind: 'If quiet periods keep staying quiet through my deadlines, 5 in a row.',
    sleep: 'eager',
  },
  'long-shots': {
    model: 'glm-5.3-flash',
    effort: 'low',
    edgeCents: 9,
    focus: 'moonshot',
    thesis: 'People price far lines as impossible; a few cents on each of many far lines pays when one lands.',
    changeMyMind: 'If 15 long shots in a row miss and my net is under minus $3.',
    sleep: 'patient',
  },
  closing: {
    model: 'claude-haiku-5-5',
    effort: 'medium',
    edgeCents: 4,
    focus: 'bell',
    thesis: 'Short above/below lines set at the current price are priced as coin flips, but drift makes one side slightly better.',
    changeMyMind: 'If my side of at-the-money closes loses 7 of the next 10.',
    sleep: 'steady',
  },
};

/** Sample fitness per label (USDC base units): edge captured, thinking spent, wakes. Score and net are derived. */
export const FIXTURE_FITNESS: Record<string, { edge: number; thinking: number; taken: number; wakes: number }> = {
  agent: { edge: 2_400_000, thinking: 610_000, taken: 6, wakes: 48 },
  versus: { edge: 1_100_000, thinking: 1_320_000, taken: 3, wakes: 44 },
  targets: { edge: 1_800_000, thinking: 540_000, taken: 5, wakes: 41 },
  'long-shots': { edge: 350_000, thinking: 90_000, taken: 2, wakes: 29 },
  closing: { edge: 600_000, thinking: 70_000, taken: 2, wakes: 33 },
  // Outside the starting five: momentum (pruned in the history) and sol-steady (regrown in its place).
  momentum: { edge: 210_000, thinking: 640_000, taken: 3, wakes: 52 },
  'sol-steady': { edge: 420_000, thinking: 60_000, taken: 2, wakes: 19 },
};

/** A fixture agent's genome: its own, else its parent's (a child copies its parent). */
export function fixtureGenome(label: string, parentLabel?: string | null): Genome | undefined {
  return FIXTURE_GENOMES[label] ?? (parentLabel ? FIXTURE_GENOMES[parentLabel] : undefined);
}

export function fixtureFitness(label: string, net: string): Fitness | undefined {
  const f = FIXTURE_FITNESS[label];
  if (!f) return undefined;
  return { edgeCaptured: String(f.edge), thinkingSpent: String(f.thinking), score: String(f.edge - f.thinking), net, taken: f.taken, wakes: f.wakes };
}

// ---- D67 history and the fixture review's obituaries and births (D71 pages) --------------------------

/** momentum (pruned 3 hours before the fixture `now`): a trend follower the desk spawned, generation 1. */
export const MOMENTUM_GENOME: Genome = {
  model: 'claude-haiku-5-5',
  effort: 'medium',
  edgeCents: 3,
  focus: 'head-to-head',
  thesis: 'Trends over the last hour continue into the next one.',
  changeMyMind: 'If following the last hour loses 7 of 12 settled bets.',
  sleep: 'eager',
};

/** Last words, in each agent's own voice, for the fixture review's obituaries (under 200 characters). */
export const FIXTURE_LAST_WORDS: Record<string, string> = {
  versus: 'The steadier side was the value side. Somebody else will have to collect on it now.',
  targets: 'Quiet never lasts. Neither did I.',
  'long-shots': 'Far lines do land. Not often enough, and not while I was paying for every look.',
  closing: 'The drift was real. It just was not worth what I spent finding it.',
  momentum: 'The trend was my friend for an hour at a time. Twelve bets was too long a friendship.',
  'sol-steady': 'I priced the quiet better than my parent did. The board did not stay quiet long enough to prove it.',
};

/** An agent's last words: its own line, else one built from its thesis. */
export function lastWordsFor(label: string, genome: Genome): string {
  const own = FIXTURE_LAST_WORDS[label.replace(/-\d+$/, '')];
  if (own) return own;
  const thesis = genome.thesis.replace(/\.$/, '');
  return `I still think ${thesis.charAt(0).toLowerCase()}${thesis.slice(1)}. The next one can prove it.`.slice(0, 199);
}
