// GET /admin/status (Bearer ADMIN_TOKEN, checked by the router): the keeper's recent attempts,
// pending deadlines, our agents' and test users' wallets, and the last settlements with the
// offerer's `odds-record` read back through the Universal Resolver.

import { formatEther, formatUnits, type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { erc20Abi } from '../core/abi';
import { KEY_INDEX, SEPOLIA } from '../core/chain';
import { AGENTS_NAME } from './durable/agents';
import { KEEPER_NAME, type KeeperStatus, type PartyActivity } from './durable/keeper';
import { errorReason, publicClientFor } from './keeper/chain';

/** Our agents (house 0, specialists 1-4) and the seed-derived test users 1000-1004. */
export const STATUS_PARTIES: ReadonlyArray<{ label: string; index: number }> = [
  { label: 'house', index: KEY_INDEX.house },
  ...[1, 2, 3, 4].map((n) => ({ label: `specialist-${n}`, index: KEY_INDEX.specialist(n) })),
  ...['user-0', 'maya', 'leo', 'priya', 'noor'].map((label, n) => ({ label, index: KEY_INDEX.testUser(n) })),
];

export interface PartyStatus extends PartyActivity {
  label: string;
  index: number;
  eth: string | null;
  usdc: string | null;
}

let addressCache: { mnemonicHash: string; addresses: Hex[] } | null = null;

async function partyAddresses(mnemonic: string): Promise<Hex[]> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(mnemonic)));
  const mnemonicHash = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (addressCache?.mnemonicHash !== mnemonicHash) {
    addressCache = { mnemonicHash, addresses: STATUS_PARTIES.map((p) => mnemonicToAccount(mnemonic, { addressIndex: p.index }).address) };
  }
  return addressCache.addresses;
}

async function balances(env: Env, addresses: Hex[]): Promise<Array<{ eth: string | null; usdc: string | null }>> {
  const pub = publicClientFor(env);
  const [eth, usdc] = await Promise.all([
    Promise.all(addresses.map((address) => pub.getBalance({ address }).then(formatEther, () => null))),
    pub
      .multicall({
        contracts: addresses.map((a) => ({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [a] }) as const),
      })
      .then((rs) => rs.map((r) => (r.status === 'success' ? formatUnits(r.result as bigint, 6) : null)))
      .catch(() => addresses.map(() => null)),
  ]);
  return addresses.map((_, i) => ({ eth: eth[i] ?? null, usdc: usdc[i] ?? null }));
}

export async function adminStatus(env: Env): Promise<unknown> {
  const keeperStub = env.KEEPER.getByName(KEEPER_NAME);
  // Viewing the status also makes sure the keeper's alarm is running (after a deploy or locally).
  const poke = await keeperStub.poke().catch((err: unknown) => ({ error: errorReason(err) }));
  const keeper = (await keeperStub.status(50)) as KeeperStatus;
  const agents = await env.AGENTS.getByName(AGENTS_NAME).status();

  let parties: PartyStatus[] | { error: string } = { error: 'AGENT_MNEMONIC is not set' };
  if (env.AGENT_MNEMONIC) {
    try {
      const addresses = await partyAddresses(env.AGENT_MNEMONIC);
      const [bal, activity] = await Promise.all([balances(env, addresses), keeperStub.activity(addresses)]);
      parties = STATUS_PARTIES.map((p, i) => ({
        label: p.label,
        index: p.index,
        ...(activity[i] as PartyActivity),
        eth: bal[i]!.eth,
        usdc: bal[i]!.usdc,
      }));
    } catch (err) {
      parties = { error: errorReason(err) };
    }
  }

  const { settlements, attempts, pending, ...rest } = keeper;
  return {
    data: env.DATA,
    now: Date.now(),
    keeper: { ...rest, poke, attempts, pending },
    parties,
    agents,
    settlements,
  };
}
