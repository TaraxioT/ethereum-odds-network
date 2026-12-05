// Agents get paid in the token their ENS name prefers, too. OddsBook pays a
// bet's winner in USDC at settlement; when an agent's ENSIP-31
// `payment-preference` names another token on Sepolia (native ETH), the
// claim step swaps that bet's payout into it through Uniswap: the calls
// payoutInPreferred sends, from the agent's Privy server wallet (sponsored,
// one batch), through the serialized sender. The house and specialists stay on USDC by default (their bankroll).

import { encodeFunctionData } from 'viem';
import { oddsBookAbi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import { formatEth, formatUsd } from '../../core/money';
import type { Bet, Hex } from '../../core/types';
import { publicClient } from '../live/clients';
import { preferenceOf, wonBet } from '../live/pay';
import type { Call } from '../live/tx';
import { sendFrom, type ServerWallet } from '../wallets';
import { NATIVE, PAYMENT_PREFERENCE_KEY, createTradingApi, encodePaymentEntry, payoutCalls, type TradingApi } from '../uniswap';
import { resolverAbi } from './ens';

let apiCache: { key: string; api: TradingApi } | null = null;

function agentApi(env: Env): TradingApi {
  if (!env.UNISWAP_API_KEY) throw new Error('UNISWAP_API_KEY is not set');
  if (apiCache?.key !== env.UNISWAP_API_KEY) apiCache = { key: env.UNISWAP_API_KEY, api: createTradingApi({ apiKey: env.UNISWAP_API_KEY, decisionOrigin: 'autonomous' }) };
  return apiCache.api;
}

/** The winner's name of a settled bet, or null. */
export function winnerOf(b: Pick<Bet, 'status' | 'outcome' | 'offer' | 'taker'>): string | null {
  if (b.status !== 'settled' || !b.outcome) return null;
  return b.outcome === 'offerer' ? b.offer.offerer.ensName : b.taker.ensName;
}

export interface AgentPayout {
  betId: string;
  token: 'USDC' | 'ETH';
  payout: bigint;
  /** ETH out (testnet rate), when swapped. */
  ethOut?: string;
  txHashes: Hex[];
  reason: string;
}

/**
 * Pay out `betId` (which `name`, sending from `wallet`, won) in the token `name` prefers.
 * Returns token USDC with no transactions when the preference is USDC.
 */
export async function payoutForAgent(env: Env, wallet: ServerWallet | string, name: string, address: Hex, betId: string): Promise<AgentPayout> {
  const { payout } = await wonBet(env, betId, address);
  const pref = await preferenceOf(env, name);
  if (pref.token.toLowerCase() !== NATIVE) {
    return { betId, token: 'USDC', payout, txHashes: [], reason: `Kept its ${formatUsd(payout)} from ${betId} in USDC, the token its name prefers.` };
  }
  const pc = publicClient(env);
  const claimable = await pc.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claimable', args: [address] });
  const { calls, quote } = await payoutCalls(pc, agentApi(env), address, { preference: pref, amount: payout, claimable });
  const sent = await sendFrom(
    env,
    wallet,
    calls.map((c): Call => ({ to: c.to, data: c.data, value: c.value > 0n ? c.value.toString() : undefined, label: c.label })),
  );
  const ethOut = quote ? formatEth(quote.amountOut) : '0';
  return {
    betId,
    token: 'ETH',
    payout,
    ethOut,
    txHashes: sent.map((s) => s.hash),
    reason: `Paid its ${formatUsd(payout)} from ${betId} as ${ethOut} ETH, the token its ENS name prefers (swapped USDC → ETH on Uniswap, testnet rate).`,
  };
}

/** The call an agent's own wallet sends to set its payment-preference (it holds that one data role on its resolver). */
export function preferenceCall(resolver: Hex, name: string, token: 'USDC' | 'ETH'): Call {
  const value = token === 'ETH' ? encodePaymentEntry(SEPOLIA.chainId) : encodePaymentEntry(SEPOLIA.chainId, SEPOLIA.usdc);
  return {
    to: resolver,
    data: encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dnsEncode(name), PAYMENT_PREFERENCE_KEY, value] }),
    label: 'payment-preference',
  };
}
