// GET /admin/status (Bearer ADMIN_TOKEN, checked by the router): the keeper's recent attempts,
// pending deadlines, our agents' and test users' wallets, and the last settlements with the
// offerer's `odds-record` read back through the Universal Resolver.

import { formatEther, formatUnits, type Hex } from 'viem';
import { erc20Abi } from '../core/abi';
import { SEPOLIA } from '../core/chain';
import { AGENTS_NAME } from './durable/agents';
import { KEEPER_NAME, type KeeperStatus, type PartyActivity } from './durable/keeper';
import { errorReason, publicClientFor } from './keeper/chain';
import { agentWalletLabel, findWallet, testUserLabel } from './wallets';

/** Our core agents and the test users, by their Privy server wallet labels (D50). */
export const STATUS_PARTIES: ReadonlyArray<{ label: string; wallet: string }> = [
  ...['agent', 'versus.agent', 'targets.agent', 'long-shots.agent', 'closing.agent'].map((a) => ({ label: a, wallet: agentWalletLabel(a) })),
  ...['user-0', 'maya', 'leo', 'priya', 'noor'].map((label, n) => ({ label, wallet: testUserLabel(n) })),
];

export interface PartyStatus extends PartyActivity {
  label: string;
  wallet: string;
  address: Hex;
  eth: string | null;
  usdc: string | null;
}

/** Wallets that exist (never creates one). */
async function partyAddresses(env: Env): Promise<Array<{ label: string; wallet: string; address: Hex }>> {
  const found = await Promise.all(STATUS_PARTIES.map((p) => findWallet(env, p.wallet).catch(() => null)));
  return STATUS_PARTIES.flatMap((p, i) => (found[i] ? [{ ...p, address: found[i]!.address }] : []));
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

  let parties: PartyStatus[] | { error: string };
  try {
    const list = await partyAddresses(env);
    const addresses = list.map((p) => p.address);
    const [bal, activity] = await Promise.all([balances(env, addresses), keeperStub.activity(addresses)]);
    parties = list.map((p, i) => ({
      ...p,
      ...(activity[i] as PartyActivity),
      eth: bal[i]!.eth,
      usdc: bal[i]!.usdc,
    }));
  } catch (err) {
    parties = { error: errorReason(err) };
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
