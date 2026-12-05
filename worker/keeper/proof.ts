// Build settle() proofs from Hermes updates: abi.encode(bytes[] startUpdate, bytes[] endUpdate).

import type { Hex } from 'viem';
import { encodeProof } from '../../core/chain';
import type { VerifiedUpdate } from './hermes';
import { proofTimes, type BetTimes, type Plan } from './plan';

export interface UpdateSource {
  updateAt(ids: readonly Hex[], t: number): Promise<VerifiedUpdate>;
}

/** Proof for a deadline bet: the update at exactly `deadline` (and at exactly `startAt` when the template needs it). */
export async function deadlineProof(plan: Plan, bet: BetTimes, hermes: UpdateSource): Promise<Hex> {
  const { start, end } = proofTimes(plan, bet);
  const startData = start === undefined ? [] : (await hermes.updateAt(plan.feeds, start)).data;
  const endData = (await hermes.updateAt(plan.feeds, end)).data;
  return encodeProof(startData, endData);
}

/**
 * Proof for a touch-style bet: the update at the crossing second `touchAt`
 * (startAt <= touchAt <= deadline), plus for big move the start update at exactly `startAt`
 * (passed in when already fetched while watching).
 */
export async function touchProof(
  plan: Plan,
  bet: BetTimes & { touchAt: number; startData?: Hex[] | null },
  hermes: UpdateSource,
): Promise<Hex> {
  if (bet.touchAt < bet.startAt || bet.touchAt > bet.deadline) {
    throw new Error(`crossing at ${bet.touchAt} is outside [${bet.startAt}, ${bet.deadline}]`);
  }
  let startData: Hex[] = [];
  if (plan.needsStart) startData = bet.startData?.length ? bet.startData : (await hermes.updateAt(plan.feeds, bet.startAt)).data;
  const touchData = (await hermes.updateAt(plan.feeds, bet.touchAt)).data;
  return encodeProof(startData, touchData);
}
