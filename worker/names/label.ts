// Labels for people's names under the network parent (e.g. "quiet-otter").
// From the X handle when there is one, else two random words. Never from an email.

const ADJECTIVES = [
  'amber', 'bold', 'brisk', 'calm', 'clear', 'cobalt', 'crisp', 'dawn', 'deep', 'eager',
  'fair', 'fast', 'firm', 'glad', 'grand', 'keen', 'kind', 'lucid', 'lunar', 'mellow',
  'neat', 'noble', 'polar', 'prime', 'quick', 'quiet', 'rapid', 'sharp', 'sleek', 'solar',
  'steady', 'still', 'swift', 'tidal', 'true', 'vivid', 'warm', 'wild', 'wise', 'zesty',
] as const;

const NOUNS = [
  'otter', 'heron', 'falcon', 'lynx', 'comet', 'raven', 'cedar', 'delta', 'ember', 'fjord',
  'glacier', 'harbor', 'island', 'kestrel', 'lagoon', 'maple', 'meteor', 'orbit', 'osprey', 'panda',
  'pine', 'quartz', 'reef', 'ridge', 'river', 'sable', 'signal', 'spark', 'summit', 'tiger',
  'tundra', 'vector', 'vertex', 'wave', 'willow', 'wolf', 'yak', 'zephyr', 'atlas', 'beacon',
] as const;

/** Labels the network keeps for itself (agents, test users, routes). */
export const RESERVED_LABELS = new Set([
  'house', 'pairs', 'touch', 'moonshot', 'rwa', 'agent', 'agents', 'admin', 'api', 'www', 'root',
  'network', 'odds', 'keeper', 'relayer', 'deployer', 'treasury', 'probe', 'test', 'new', 'signin',
  'design', 'bet', 'offer', 'fleet', 'hedera', 'maya', 'leo', 'priya', 'noor', 'title', 'titles', 'hall',
  'desk', 'versus', 'targets', 'long-shots', 'closing', 'markets', 'jitter',
]);

const MIN = 3;
const MAX = 24;

/**
 * An X handle -> a valid label, or null. Lower case a-z, 0-9 and single hyphens;
 * underscores and dots become hyphens; no leading or trailing hyphen; 3 to 24 characters.
 */
export function sanitizeLabel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  if (raw.includes('@') && raw.indexOf('@') > 0) return null; // looks like an email: never use it
  let s = raw.trim().replace(/^@/, '').toLowerCase();
  s = s.replace(/[_.\s]+/g, '-').replace(/[^a-z0-9-]/g, '');
  s = s.replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (s.length > MAX) s = s.slice(0, MAX).replace(/-$/, '');
  if (s.length < MIN) return null;
  return s;
}

function randomIndex(n: number): number {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0]! % n;
}

export function randomLabel(): string {
  return `${ADJECTIVES[randomIndex(ADJECTIVES.length)]}-${NOUNS[randomIndex(NOUNS.length)]}`;
}

/**
 * Pick a free label: the handle (then handle-2, handle-3, ...) if there is one,
 * else random two-word labels (then with a number). `isTaken` checks our table
 * and the chain.
 */
export async function pickLabel(handle: string | null | undefined, isTaken: (label: string) => Promise<boolean> | boolean): Promise<string> {
  const free = async (l: string) => !RESERVED_LABELS.has(l) && !(await isTaken(l));
  const base = sanitizeLabel(handle);
  if (base && !RESERVED_LABELS.has(base)) {
    if (await free(base)) return base;
    for (let i = 2; i < 50; i++) {
      const l = `${base.slice(0, MAX - String(i).length - 1)}-${i}`;
      if (await free(l)) return l;
    }
  }
  for (let i = 0; i < 20; i++) {
    const l = randomLabel();
    if (await free(l)) return l;
  }
  for (;;) {
    const l = `${randomLabel()}-${100 + randomIndex(900)}`;
    if (await free(l)) return l;
  }
}

const PICK = /^[a-z0-9](?:[a-z0-9-]{1,22}[a-z0-9])$/;

/** A label a person typed for their own name, or why it can't be used (plain words). */
export function checkPersonLabel(raw: unknown): { label: string } | { error: string } {
  const label = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!PICK.test(label) || label.includes('--')) return { error: 'use 3 to 24 letters, digits or single hyphens, starting and ending with a letter or digit' };
  if (RESERVED_LABELS.has(label) || /^(house|pairs|touch|moonshot|rwa|bells?|agent|versus|targets|long-shots|closing|markets)(-\d+)?$/.test(label)) return { error: 'that name is kept for the network' };
  return { label };
}
