// One Privy policy per wallet kind (decision D50). Privy denies anything no rule
// allows, so each policy lists only what that kind of wallet does, on Sepolia only:
//
//   every kind  OddsBook (offer, take, side bet, cancel, claim), with stake caps on take
//               and side bet; USDC approve only to OddsBook or a Uniswap proxy / Permit2;
//               Uniswap routers and proxies (pay with ETH, payouts in the preferred token);
//               the wallet's own ENS resolver (records it may edit); EIP-712 consents to be
//               listed on its ENS name (ENSIP-28; Privy matches typed data by domain chain only) and
//               plain message signatures.
//   house       may also fund agents it spawns (USDC transfer up to SPAWN_CAP),
//               register agents on ERC-8004, and launch cups (D79: approve and escrow a
//               bounty up to CUP_BOUNTY_CAP on Cups, once Cups is deployed).
//   agent       specialists and spawned agents: USDC back to the house or its parent only;
//               ERC-8004; bankrolls for its own children (up to $10, recipients pinned).
//   house, agent  a department writes its workers' jobs: calls to each worker's resolver, where it holds only the
//               `settings` key (D74; the resolver's roles are the real fence).
//   house, agent  thinking payments to the network's operating account (up to $3; D51).
//   user-agent  people's own agents: USDC only to their owner's embedded wallet.
//   test-user   automation stand-ins for people: USDC transfers up to the per-bet cap
//               (funding their own agent).
//
// The template is per kind; each wallet gets its own copy so its own resolver, owner
// and house address can be pinned. OddsBook keeps its own per-bet cap; Privy's checks
// are a second fence, not the only one.

import { parseAbi } from 'viem';
import { CHAIN } from '../../core/chain';
import type { Hex } from '../../core/types';
import { IS_MAINNET, deployment } from '../../core/deployment';
import { PERMIT2, SWAP_PROXIES } from '../uniswap/constants';

export type PolicyKind = 'house' | 'agent' | 'user-agent' | 'test-user';

export interface PolicyOptions {
  /** The wallet's own ENS resolver (records it may write). */
  resolver?: Hex | null;
  /** user-agent: the owner's embedded wallet (the only USDC recipient). */
  owner?: Hex | null;
  /** agent: the house wallet (USDC may go back to it). */
  house?: Hex | null;
  /** agent: its parent agent's wallet, when not the house (a retired child's USDC goes back to it). */
  parent?: Hex | null;
  /** house and agents: their children's wallets (a parent pays each child's bankroll). Merged, never replaced. */
  children?: Hex[] | null;
  /** house and agents: the network's operating account, which agents pay for their own thinking (D51). */
  operator?: Hex | null;
  /** D74, a department: its workers' resolvers, where it writes their jobs (`settings`). Merged, never replaced. */
  workerResolvers?: Hex[] | null;
}

export const CAIP2 = `eip155:${CHAIN.chainId}`;
/** Largest single take or side bet a policy allows (USDC base units): $100, the network's per-bet cap. */
export const STAKE_CAP = 100_000_000n;
/** Largest USDC transfer the house may make in one go (funding a spawned agent). */
export const SPAWN_CAP = 25_000_000n;
/** Largest bankroll a parent agent gives a child it spawns ($10, worker/mind/limits.ts bankrollCheck). */
export const BANKROLL_CAP = 10_000_000n;
/** Largest cup bounty the desk agent may escrow in one launch (D79; the first cup is $20). */
export const CUP_BOUNTY_CAP = 50_000_000n;
/** Largest single payment for thinking ($3, the house's daily thinking budget). */
export const THINKING_CAP = 3_000_000n;

/** Universal Routers the Trading API targets on this build's chain (see worker/uniswap/constants.ts). */
const UNIVERSAL_ROUTERS: Hex[] = IS_MAINNET
  ? ['0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af']
  : ['0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b', '0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3'];
const IDENTITY_REGISTRY = deployment.erc8004.identityRegistry as Hex;

const abiJson = (sig: string) => {
  const [item] = parseAbi([sig] as readonly string[]) as unknown as Array<Record<string, unknown>>;
  return [item];
};
const TAKE_ABI = abiJson('function take(uint256 offerId, uint256 takerAmount)');
const SIDE_ABI = abiJson('function sideBet(uint256 betId, bool onYes, uint256 amount)');
const APPROVE_ABI = abiJson('function approve(address spender, uint256 amount) returns (bool)');
const TRANSFER_ABI = abiJson('function transfer(address to, uint256 amount) returns (bool)');

type Condition = Record<string, unknown>;
export interface Rule {
  name: string;
  method: string;
  action: 'ALLOW' | 'DENY';
  conditions: Condition[];
}

const tx = (field: string, operator: string, value: string | string[]): Condition => ({ field_source: 'ethereum_transaction', field, operator, value });
const call = (abi: unknown, field: string, operator: string, value: string | string[]): Condition => ({ field_source: 'ethereum_calldata', abi, field, operator, value });
const onChain = tx('chain_id', 'eq', String(CHAIN.chainId));

/** The same rule for single sends and for batched calls (wallet_sendCalls checks each call). */
function both(name: string, action: Rule['action'], conditions: Condition[]): Rule[] {
  return [
    { name, method: 'eth_sendTransaction', action, conditions: [onChain, ...conditions] },
    { name: `${name} (batch)`, method: 'wallet_sendCalls', action, conditions: [onChain, ...conditions] },
  ];
}

const BOOKS = [CHAIN.oddsBook, CHAIN.legacy.oddsBook];

/** The rules for one wallet. Pure: the same inputs give the same rules (compared to decide on an update). */
export function policyRules(kind: PolicyKind, opts: PolicyOptions = {}): Rule[] {
  const rules: Rule[] = [
    // The legacy book too: bets opened there still settle and are claimed there (D40).
    ...both('odds book', 'ALLOW', [tx('to', 'in', BOOKS)]),
    ...both('take over the cap', 'DENY', [tx('to', 'in', BOOKS), call(TAKE_ABI, 'take.takerAmount', 'gt', STAKE_CAP.toString())]),
    ...both('side bet over the cap', 'DENY', [tx('to', 'in', BOOKS), call(SIDE_ABI, 'sideBet.amount', 'gt', STAKE_CAP.toString())]),
    ...both('approve USDC to the odds book or Uniswap', 'ALLOW', [
      tx('to', 'eq', CHAIN.usdc),
      call(APPROVE_ABI, 'approve.spender', 'in', [CHAIN.oddsBook, ...SWAP_PROXIES, PERMIT2]),
    ]),
    ...both('Uniswap swaps', 'ALLOW', [tx('to', 'in', [...UNIVERSAL_ROUTERS, ...SWAP_PROXIES])]),
  ];
  if (opts.resolver) rules.push(...both('own ENS records', 'ALLOW', [tx('to', 'eq', opts.resolver)]));
  if (kind === 'house' || kind === 'agent') rules.push(...both('ERC-8004 registration', 'ALLOW', [tx('to', 'eq', IDENTITY_REGISTRY)]));
  if (kind === 'house') {
    rules.push(...both('fund spawned agents', 'ALLOW', [tx('to', 'eq', CHAIN.usdc), call(TRANSFER_ABI, 'transfer.amount', 'lte', SPAWN_CAP.toString())]));
    // D79: the desk agent launches cups: it escrows a bounty (up to CUP_BOUNTY_CAP) on the Cups contract.
    if (CHAIN.cups) {
      rules.push(
        ...both('approve a cup bounty', 'ALLOW', [tx('to', 'eq', CHAIN.usdc), call(APPROVE_ABI, 'approve.spender', 'eq', CHAIN.cups), call(APPROVE_ABI, 'approve.amount', 'lte', CUP_BOUNTY_CAP.toString())]),
        ...both('launch a cup', 'ALLOW', [tx('to', 'eq', CHAIN.cups)]),
      );
    }
  }
  if (kind === 'agent') {
    const back = [opts.house, opts.parent].filter((a): a is Hex => Boolean(a));
    if (back.length) rules.push(...both('return USDC to the house or the parent', 'ALLOW', [tx('to', 'eq', CHAIN.usdc), call(TRANSFER_ABI, 'transfer.to', 'in', back)]));
  }
  if ((kind === 'house' || kind === 'agent') && opts.children?.length) {
    rules.push(
      ...both("bankroll its own children", 'ALLOW', [
        tx('to', 'eq', CHAIN.usdc),
        call(TRANSFER_ABI, 'transfer.to', 'in', opts.children),
        call(TRANSFER_ABI, 'transfer.amount', 'lte', BANKROLL_CAP.toString()),
      ]),
    );
  }
  if ((kind === 'house' || kind === 'agent') && opts.operator) {
    rules.push(
      ...both('pay for its own thinking', 'ALLOW', [
        tx('to', 'eq', CHAIN.usdc),
        call(TRANSFER_ABI, 'transfer.to', 'eq', opts.operator),
        call(TRANSFER_ABI, 'transfer.amount', 'lte', THINKING_CAP.toString()),
      ]),
    );
  }
  if ((kind === 'house' || kind === 'agent') && opts.workerResolvers?.length) {
    rules.push(...both("write its workers' jobs", 'ALLOW', [tx('to', 'in', opts.workerResolvers)]));
  }
  if (kind === 'user-agent' && opts.owner) {
    rules.push(...both("USDC back to the owner's wallet", 'ALLOW', [tx('to', 'eq', CHAIN.usdc), call(TRANSFER_ABI, 'transfer.to', 'eq', opts.owner)]));
  }
  if (kind === 'test-user') {
    rules.push(...both('fund own agent', 'ALLOW', [tx('to', 'eq', CHAIN.usdc), call(TRANSFER_ABI, 'transfer.amount', 'lte', STAKE_CAP.toString())]));
  }
  rules.push(
    {
      name: 'ENSIP-28 consent',
      method: 'eth_signTypedData_v4',
      action: 'ALLOW',
      conditions: [{ field_source: 'ethereum_typed_data_domain', field: 'chainId', operator: 'eq', value: String(CHAIN.chainId) }],
    },
    { name: 'messages', method: 'personal_sign', action: 'ALLOW', conditions: [] },
  );
  return rules;
}

/** Stable short fingerprint of a rule list, to tell whether a stored policy needs an update. */
export async function rulesKey(rules: Rule[]): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(rules))));
  return [...bytes.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
