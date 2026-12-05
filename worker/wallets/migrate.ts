// POST /admin/wallets (Bearer ADMIN_TOKEN): the Worker's half of the D50 wallet migration.
// Creates (or finds) the Privy server wallet for every party the Worker acts for and
// answers the list the chain half needs (scripts/wallets-migrate.ts):
//   fleet agents     agent-<label>; their name steps rewind to `link` so the Agents object
//                    re-links the hook and rewrites addr, consent, roles and records itself
//   test users 0-4   test-<n> (the names maya, leo, ... keep their resolvers)
//   people's agents  user-agent-<n>; the Tokens and Names rows move to the new address
// Idempotent: run it as often as needed.

import { fixturePerson } from '../../core/fixtures';
import type { Hex } from '../../core/types';
import { AGENTS_NAME } from '../durable/agents';
import { NAMES_NAME } from '../durable/names';
import { TOKENS_NAME } from '../tokens/store';
import { ensureWallet, testUserLabel, userAgentLabel } from './index';

export interface MigrationParty {
  kind: 'agent' | 'test-user' | 'user-agent';
  /** ENS label under the parent. */
  label: string;
  wallet: string;
  address: Hex;
  /** The address the Worker used before (people's agents only; the script derives the rest). */
  previous?: string | null;
  /** Fleet agents and people's agents: their index before D50 (house 0, specialists, user agent n). */
  n?: number;
  status?: string;
}

export async function migrateWallets(env: Env): Promise<MigrationParty[]> {
  const out: MigrationParty[] = [];
  const agents = env.AGENTS.getByName(AGENTS_NAME);
  for (const a of await agents.names()) {
    const r = await agents.rewallet(a.label);
    if (r) out.push({ kind: 'agent', label: a.label, wallet: `agent-${a.label}`, address: r.address, status: r.status });
  }
  await agents.start();
  for (let n = 0; n <= 4; n++) {
    const person = fixturePerson(n);
    if (!person) continue;
    const w = await ensureWallet(env, testUserLabel(n), 'test-user');
    out.push({ kind: 'test-user', label: person.ensName.split('.')[0]!, wallet: w.label, address: w.address, n });
  }
  const tokens = env.TOKENS.getByName(TOKENS_NAME);
  const names = env.NAMES.getByName(NAMES_NAME);
  for (const row of await tokens.agents()) {
    const w = await ensureWallet(env, userAgentLabel(row.n), 'user-agent', { owner: row.owner as Hex });
    let previous: string | null = null;
    if (row.address.toLowerCase() !== w.address.toLowerCase()) {
      previous = await tokens.setAgentAddress(row.n, w.address);
      if (previous) await names.rekey(previous as Hex, w.address);
    }
    out.push({ kind: 'user-agent', label: row.label, wallet: w.label, address: w.address, previous, n: row.n });
  }
  return out;
}
