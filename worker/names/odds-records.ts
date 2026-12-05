// Every name's record, from one source: its ENS `odds-record` text, read through the
// Universal Resolver exactly as the profile's Records tab reads it (worker/live/profile.ts).
// The fleet, the lineage and the agents' own status use this; the live read model keeps the
// same value per name in its `name_records` table (worker/live/indexer.ts) for the board,
// /api/people, profiles and /api/me.
//
// Reads are batched into one multicall and cached per isolate for a minute; a failed read
// keeps the last value it had.

import { decodeFunctionResult, encodeFunctionData, namehash, parseAbi } from 'viem';
import { dnsEncode, SEPOLIA } from '../../core/chain';
import { parseOddsRecord } from '../../core/odds-record';
import type { ProfileRecord } from '../../core/types';
import { publicClient } from '../live/clients';

const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);

/** How long a read is served from the per-isolate cache. */
export const ODDS_RECORD_TTL = 60_000;

const cache = new Map<string, { at: number; text: string | null }>();

/** Forget cached reads (tests, or after a write this isolate made). */
export function forgetOddsRecords(names?: string[]): void {
  if (!names) cache.clear();
  else for (const n of names) cache.delete(n);
}

/** The `odds-record` text of each name (null when unset or the name doesn't resolve). */
export async function oddsRecordTexts(env: Env, names: string[], now = Date.now()): Promise<Map<string, string | null>> {
  const want = [...new Set(names)];
  const stale = want.filter((n) => {
    const hit = cache.get(n);
    return !hit || now - hit.at >= ODDS_RECORD_TTL;
  });
  if (stale.length > 0) {
    try {
      const res = await publicClient(env).multicall({
        allowFailure: true,
        contracts: stale.map(
          (n) =>
            ({
              address: SEPOLIA.universalResolver,
              abi: urAbi,
              functionName: 'resolve',
              args: [dnsEncode(n), encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(n), 'odds-record'] })],
            }) as const,
        ),
      });
      stale.forEach((n, i) => {
        const r = res[i];
        if (r?.status === 'success') {
          const [data] = r.result as readonly [`0x${string}`, `0x${string}`];
          const text = decodeFunctionResult({ abi: textAbi, functionName: 'text', data });
          cache.set(n, { at: now, text: text || null });
        } else {
          // The Universal Resolver reverts for a name with no resolver: it has no record.
          cache.set(n, { at: now, text: null });
        }
      });
    } catch (err) {
      // RPC down: keep serving what we had.
      console.warn(JSON.stringify({ msg: 'odds-records: read failed', names: stale.length, error: String(err).slice(0, 200) }));
    }
  }
  return new Map(want.map((n) => [n, cache.get(n)?.text ?? null]));
}

/** Each name's record parsed from its `odds-record`; names with no readable record are left out. */
export async function oddsRecords(env: Env, names: string[], now = Date.now()): Promise<Map<string, ProfileRecord>> {
  const texts = await oddsRecordTexts(env, names, now);
  const out = new Map<string, ProfileRecord>();
  for (const [n, t] of texts) {
    const r = parseOddsRecord(t);
    if (r) out.set(n, r);
  }
  return out;
}
