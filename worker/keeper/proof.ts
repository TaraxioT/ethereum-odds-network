// Build settle() proofs from Hermes updates: abi.encode(bytes[] startUpdate, bytes[] endUpdate).

import type { Hex } from 'viem';
import { encodeProof } from '../../core/chain';
import type { VerifiedUpdate } from './hermes';
import { GRACE_S, proofTimes, type BetTimes, type Plan } from './plan';

export interface UpdateSource {
  updateAt(ids: readonly Hex[], t: number, maxLagS?: number): Promise<VerifiedUpdate>;
}

/**
 * Proof for a deadline bet: the first update at or after `deadline` (and `startAt` when the template needs it),
 * published no later than GRACE after it: exactly what `parsePriceFeedUpdatesUnique(T, T + GRACE)` accepts.
 */
export async function deadlineProof(plan: Plan, bet: BetTimes, hermes: UpdateSource): Promise<Hex> {
  const { start, end } = proofTimes(plan, bet);
  const startData = start === undefined ? [] : (await hermes.updateAt(plan.feeds, start, GRACE_S)).data;
  const endData = (await hermes.updateAt(plan.feeds, end, GRACE_S)).data;
  return encodeProof(startData, endData);
}

/**
 * Proof for a touch-style bet: the update at the crossing second `touchAt`
 * (startAt <= touchAt <= deadline), plus for big move the start update at `startAt`
 * (passed in when already fetched while watching). `touchData` is the crossing update when the history scan
 * already holds it.
 */
export async function touchProof(
  plan: Plan,
  bet: BetTimes & { touchAt: number; startData?: Hex[] | null; touchData?: Hex[] | null },
  hermes: UpdateSource,
): Promise<Hex> {
  if (bet.touchAt < bet.startAt || bet.touchAt > bet.deadline) {
    throw new Error(`crossing at ${bet.touchAt} is outside [${bet.startAt}, ${bet.deadline}]`);
  }
  let startData: Hex[] = [];
  if (plan.needsStart) startData = bet.startData?.length ? bet.startData : (await hermes.updateAt(plan.feeds, bet.startAt, GRACE_S)).data;
  const touchData = bet.touchData?.length ? bet.touchData : (await hermes.updateAt(plan.feeds, bet.touchAt)).data;
  return encodeProof(startData, touchData);
}
