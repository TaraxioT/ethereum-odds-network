// The agents object: runs every house agent (house, specialists) in one loop
// on an alarm. Stub for S0; S4 fills it in.

import { DurableObject } from 'cloudflare:workers';
import type { Hex } from '../../core/types';

export const AGENTS_NAME = 'agents';

export interface AgentStatus {
  name: string;
  address: Hex;
  ethBalance: string;
  usdcBalance: string;
  openOffers: number;
  lastAction?: { at: number; action: string; reason: string };
}

export class Agents extends DurableObject<Env> {
  override async alarm(): Promise<void> {
    // S4: each agent looks at prices and its book, then posts, cancels or takes.
  }

  status(): AgentStatus[] {
    return [];
  }
}
