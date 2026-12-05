// The naming rule for sub-agents (D62). Pure, unit-tested in test/agent-label.test.ts.
//
// A sub-agent's leaf is `<asset>-<plain word>`: the asset is a symbol from core/feeds.ts (eth, btc, xau ...),
// the word one plain trading word from PLAIN_WORDS, so the name says what it bets on: eth-dips, btc-breakouts.
// Invented names (jitter, kite) are refused. A leaf is never reused anywhere in the fleet, because a name's
// resolver address and its wallet derive from it: a regrown agent takes the next generation, eth-dips-2.

import { FEEDS } from '../../core/feeds';

/** Asset words: each feed's base symbol in lower case (ETH/USD -> eth, XAU/USD -> xau, TSLA -> tsla). */
export const ASSET_WORDS: readonly string[] = [...new Set(FEEDS.map((f) => f.symbol.split('/')[0]!.toLowerCase()))];

/** Plain words a sub-agent's name may use after its asset. */
export const PLAIN_WORDS: readonly string[] = [
  'dips', 'rips', 'wicks', 'breakouts', 'ranges', 'fades', 'moves', 'swings', 'closes', 'opens',
  'highs', 'lows', 'trends', 'chop', 'gaps', 'spikes', 'drift', 'bounces', 'squeezes', 'calm',
  'storms', 'levels', 'lines', 'floors', 'ceilings', 'momentum', 'reversals', 'runs', 'slides', 'rallies',
  'pullbacks', 'quiet', 'weekends', 'mornings', 'nights', 'tails', 'edges', 'touches', 'longshots', 'pairs',
];

const SHAPE = /^([a-z]+)-([a-z]+)$/;

/** A leaf a mind asked for, or why it can't be used (plain words, for the mind to read). */
export function checkChildLeaf(raw: unknown): { leaf: string } | { error: string } {
  const leaf = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const m = SHAPE.exec(leaf);
  const rule = `a sub-agent's name is <asset>-<word>: the asset one of ${ASSET_WORDS.join(', ')}; the word one of ${PLAIN_WORDS.join(', ')} (e.g. eth-dips)`;
  if (!m) return { error: `"${leaf}" is not two words joined by a hyphen; ${rule}` };
  if (!ASSET_WORDS.includes(m[1]!)) return { error: `"${m[1]}" is not an asset the network prices; ${rule}` };
  if (!PLAIN_WORDS.includes(m[2]!)) return { error: `"${m[2]}" is not one of the plain words; invented names are refused; ${rule}` };
  return { leaf };
}

/** The leaf itself if it was never used, else the next free generation (eth-dips-2, eth-dips-3 ...). */
export function nextGeneration(leaf: string, used: ReadonlySet<string>): string {
  if (!used.has(leaf)) return leaf;
  for (let i = 2; ; i++) if (!used.has(`${leaf}-${i}`)) return `${leaf}-${i}`;
}
