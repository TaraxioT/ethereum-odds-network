// OddsBook v3 signed offers (D80, D92): the EIP-712 shape an offerer signs, shared by the Worker (house agents sign,
// the API serves signed offers, the keeper settles) and the web app (a person signs; a taker sends offer + signature).
// Must match OddsBookV3.OFFER_TYPEHASH and its domain ("OddsBook", "3", chain id, book address) exactly;
// test/signed-offer.test.ts checks a hash computed by the contract itself.
import { hashTypedData, type Hex, type TypedDataDomain } from 'viem';

export const OFFER_TYPES = {
  SignedOffer: [
    { name: 'offerer', type: 'address' },
    { name: 'funder', type: 'address' },
    { name: 'source', type: 'address' },
    { name: 'params', type: 'bytes' },
    { name: 'offererStake', type: 'uint256' },
    { name: 'takerStake', type: 'uint256' },
    { name: 'expiresAt', type: 'uint64' },
    { name: 'deadline', type: 'uint64' },
    { name: 'duration', type: 'uint64' },
    { name: 'challengeTo', type: 'address' },
    { name: 'exclusiveUntil', type: 'uint64' },
    { name: 'title', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const;

/** What an offerer signs (amounts in USDC micro-units; times in unix seconds). */
export interface SignedOffer {
  offerer: Hex;
  /** Pays the offerer's stake and gets its winnings: the offerer, or the desk bankroll at the top of its allowance line. */
  funder: Hex;
  source: Hex;
  params: Hex;
  offererStake: bigint;
  takerStake: bigint;
  expiresAt: bigint;
  deadline: bigint;
  duration: bigint;
  challengeTo: Hex;
  exclusiveUntil: bigint;
  title: Hex;
  nonce: bigint;
}

export const ZERO_ADDRESS: Hex = '0x0000000000000000000000000000000000000000';
export const ZERO_BYTES32: Hex = '0x0000000000000000000000000000000000000000000000000000000000000000';

export function offerDomain(chainId: number, book: Hex): TypedDataDomain {
  return { name: 'OddsBook', version: '3', chainId, verifyingContract: book };
}

/** The full typed-data payload for `signTypedData` (viem, Privy `eth_signTypedData_v4`). */
export function offerTypedData(chainId: number, book: Hex, offer: SignedOffer) {
  return { domain: offerDomain(chainId, book), types: OFFER_TYPES, primaryType: 'SignedOffer' as const, message: offer };
}

/** The offer's hash: its id before it is taken (`OddsBookV3.hashOffer`, the key of `offerState`). */
export function hashOffer(chainId: number, book: Hex, offer: SignedOffer): Hex {
  return hashTypedData(offerTypedData(chainId, book, offer));
}

/** The tuple `take(offer, signature, amount)` and `cancel(offer)` expect, in ABI order. */
export const offerTuple = (o: SignedOffer) => ({ ...o });

/** USDC amounts as JSON-safe strings, for storing and serving signed offers. */
export function offerToJson(o: SignedOffer): Record<keyof SignedOffer, string> {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])) as Record<keyof SignedOffer, string>;
}

const BIG: readonly (keyof SignedOffer)[] = ['offererStake', 'takerStake', 'expiresAt', 'deadline', 'duration', 'exclusiveUntil', 'nonce'];

export function offerFromJson(j: Record<string, string>): SignedOffer {
  const o: Record<string, unknown> = { ...j };
  for (const k of BIG) o[k] = BigInt(j[k] ?? '0');
  return o as unknown as SignedOffer;
}
