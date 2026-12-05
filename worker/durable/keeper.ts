// The keeper: one object that watches deadlines and touch lines and settles
// bets on Durable Object alarms (not Workflows). Every attempt and its result
// goes to the event log. Stub for S0; S3 fills it in.

import { DurableObject } from 'cloudflare:workers';
import type { KeeperAttempt } from '../../core/types';

export const KEEPER_NAME = 'keeper';

export interface KeeperPending {
  betId: string;
  deadline: number;
}

export interface KeeperStatus {
  attempts: KeeperAttempt[];
  pending: KeeperPending[];
}

export class Keeper extends DurableObject<Env> {
  override async alarm(): Promise<void> {
    // S3: fetch Hermes updates for due bets, settle or refund, log each attempt.
  }

  status(): KeeperStatus {
    return { attempts: [], pending: [] };
  }
}
