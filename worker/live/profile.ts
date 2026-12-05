// GET /api/profiles/:name in DATA=live: the read model's profile plus the
// fields the profile page needs (it crashed without them), and two records read
// live through the Universal Resolver: odds-record (written by the settlement
// contract) and the ENSIP-31 payment-preference ("Paid in").

import type { EnsRecord, ProfileResponse } from '../../core/api';
import { SEPOLIA } from '../../core/chain';
import { readRecord } from '../agents/ens';
import { NATIVE, preferenceFromRecord } from '../uniswap';
import type { Hex } from '../../core/types';
import { parseOddsRecord } from '../../core/odds-record';

const paidIn = (raw: Hex): string => {
  const p = preferenceFromRecord(raw, SEPOLIA.chainId, SEPOLIA.usdc);
  if (p.source === 'default') return raw === '0x' ? 'Not set: paid in USDC' : `Paid in USDC (record ${p.reason})`;
  return p.token.toLowerCase() === NATIVE ? 'Paid in ETH on Sepolia' : p.token.toLowerCase() === SEPOLIA.usdc.toLowerCase() ? 'Paid in USDC on Sepolia' : `Paid in ${p.token} on Sepolia`;
};

export async function liveRecords(env: Env, name: string, kind: 'person' | 'agent'): Promise<EnsRecord[]> {
  const [odds, pref] = await Promise.all([
    readRecord(env, name, { kind: 'text', key: 'odds-record' }).catch(() => null),
    readRecord(env, name, { kind: 'data', key: 'payment-preference' }).catch(() => null),
  ]);
  const out: EnsRecord[] = [];
  if (odds) out.push({ key: 'odds-record', kind: 'text', value: odds, standard: 'custom', writer: 'settlement contract' });
  const raw = (pref ?? '0x') as Hex;
  out.push({ key: 'payment-preference', kind: 'data', value: raw, display: paidIn(raw), standard: 'ENSIP-31', writer: kind === 'agent' ? 'the agent' : 'the owner' });
  return out;
}

/** Fill what the live read model leaves out, so the page renders. */
export async function completeProfile(env: Env, v: Partial<ProfileResponse> & Pick<ProfileResponse, 'now' | 'profile' | 'offers' | 'bets'>): Promise<ProfileResponse> {
  const records = v.records ?? (await liveRecords(env, v.profile.name, v.profile.kind === 'agent' ? 'agent' : 'person'));
  // The header's record is the Records tab's odds-record, parsed: one value on the page.
  const odds = parseOddsRecord(records.find((r) => r.key === 'odds-record')?.value);
  if (odds) v = { ...v, profile: { ...v.profile, record: odds } };
  return {
    records,
    followers: [],
    following: [],
    viewerFollows: false,
    settlements: v.bets.filter((b) => b.status !== 'live').length,
    people: {},
    ...v,
  };
}
