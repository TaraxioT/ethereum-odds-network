// ENSIP-31 `payment-preference`: which asset a name wants to be paid in.
// The record is ERC-7930 interoperable addresses joined end to end:
//   version(2) chainType(2) chainRefLen(1) chainRef addrLen(1) addr
// A zero-length address means the chain's native asset. Clients must ignore the
// whole record if any entry is malformed (ENSIP-31 "Parsing").
import {
  decodeFunctionResult,
  encodeFunctionData,
  hexToBytes,
  isHex,
  namehash,
  toHex,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { dnsEncode } from '../../core/chain';
import { NATIVE, SEPOLIA_CHAIN_ID, SEPOLIA_USDC } from './constants';

export const PAYMENT_PREFERENCE_KEY = 'payment-preference';
/** ERC-7930 chain type for EIP-155 (EVM) chains. */
export const CHAIN_TYPE_EIP155 = 0x0000;

export interface PaymentEntry {
  chainType: number;
  /** Chain reference as raw bytes (big-endian chain id for EIP-155). */
  chainRef: Hex;
  /** EIP-155 chain id, when chainType is EIP-155. */
  chainId?: number;
  /** Token address, or null for the chain's native asset. */
  address: Hex | null;
}

/**
 * Parse a payment-preference record. Returns [] for an empty record and null if
 * any entry is malformed (the caller must then ignore the whole record).
 */
export function decodePaymentPreference(value: Hex | Uint8Array): PaymentEntry[] | null {
  let bytes: Uint8Array;
  if (typeof value === 'string') {
    if (!isHex(value) || value.length % 2 !== 0) return null;
    bytes = hexToBytes(value);
  } else {
    bytes = value;
  }
  const entries: PaymentEntry[] = [];
  let i = 0;
  while (i < bytes.length) {
    // Fixed part: version(2) chainType(2) chainRefLen(1).
    if (i + 5 > bytes.length) return null;
    const version = (bytes[i]! << 8) | bytes[i + 1]!;
    if (version !== 1) return null;
    const chainType = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    const refLen = bytes[i + 4]!;
    // Every entry names a chain (a token on a chain, or the chain's native asset).
    if (refLen === 0) return null;
    const refStart = i + 5;
    if (refStart + refLen + 1 > bytes.length) return null;
    const chainRef = bytes.slice(refStart, refStart + refLen);
    const addrLen = bytes[refStart + refLen]!;
    const addrStart = refStart + refLen + 1;
    if (addrStart + addrLen > bytes.length) return null;
    const addr = bytes.slice(addrStart, addrStart + addrLen);

    const entry: PaymentEntry = { chainType, chainRef: toHex(chainRef), address: addrLen === 0 ? null : toHex(addr) };
    if (chainType === CHAIN_TYPE_EIP155) {
      // EVM: a chain id of at most 32 bytes without leading zeros, and a 20-byte address or none.
      if (refLen > 32 || chainRef[0] === 0) return null;
      if (addrLen !== 0 && addrLen !== 20) return null;
      const id = BigInt(toHex(chainRef));
      if (id > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      entry.chainId = Number(id);
    }
    entries.push(entry);
    i = addrStart + addrLen;
  }
  return entries;
}

/** Encode one ERC-7930 entry for an EVM chain (address omitted = native asset). */
export function encodePaymentEntry(chainId: number, address?: Address): Hex {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = `0${ref}`;
  const refLen = (ref.length / 2).toString(16).padStart(2, '0');
  const addr = address ? address.slice(2).toLowerCase() : '';
  const addrLen = (addr.length / 2).toString(16).padStart(2, '0');
  return `0x0001${'0000'}${refLen}${ref}${addrLen}${addr}`;
}

/**
 * The asset to pay in on `chainId`: the earliest entry for that chain.
 * Returns NATIVE for the native asset, a token address, or null if the record
 * lists nothing on this chain.
 */
export function preferredTokenOn(entries: PaymentEntry[], chainId: number): Address | null {
  const e = entries.find((x) => x.chainType === CHAIN_TYPE_EIP155 && x.chainId === chainId);
  if (!e) return null;
  return (e.address ?? NATIVE) as Address;
}

export interface PaymentPreference {
  /** Token to pay out in on this chain (NATIVE = ETH). */
  token: Address;
  /** `record` when the name's record chose it, else `default` (USDC). */
  source: 'record' | 'default';
  /** Why the default was used. */
  reason?: 'unset' | 'malformed' | 'no-entry-for-chain' | 'unresolved';
  raw: Hex | null;
}

const universalResolverAbi = [
  {
    type: 'function',
    name: 'resolve',
    stateMutability: 'view',
    inputs: [
      { name: 'name', type: 'bytes' },
      { name: 'data', type: 'bytes' },
    ],
    outputs: [
      { name: '', type: 'bytes' },
      { name: '', type: 'address' },
    ],
  },
] as const;

const dataRecordAbi = [
  {
    type: 'function',
    name: 'data',
    stateMutability: 'view',
    inputs: [
      { name: 'node', type: 'bytes32' },
      { name: 'key', type: 'string' },
    ],
    outputs: [{ name: '', type: 'bytes' }],
  },
] as const;

/** Read a raw ENSIP-24 data record through the Universal Resolver. */
export async function readDataRecord(
  client: Pick<PublicClient, 'readContract'>,
  universalResolver: Address,
  ensName: string,
  key: string,
): Promise<Hex> {
  const call = encodeFunctionData({ abi: dataRecordAbi, functionName: 'data', args: [namehash(ensName), key] });
  const [result] = await client.readContract({
    address: universalResolver,
    abi: universalResolverAbi,
    functionName: 'resolve',
    args: [dnsEncode(ensName), call],
  });
  return decodeFunctionResult({ abi: dataRecordAbi, functionName: 'data', data: result });
}

/**
 * The token `ensName` wants to be paid in on `chainId`, from its ENSIP-31 record.
 * Falls back to USDC (no swap) when the record is unset, malformed, has no entry
 * for this chain, or the name does not resolve.
 */
export async function readPaymentPreference(
  client: Pick<PublicClient, 'readContract'>,
  ensName: string,
  opts: { universalResolver: Address; chainId?: number; usdc?: Address },
): Promise<PaymentPreference> {
  const chainId = opts.chainId ?? SEPOLIA_CHAIN_ID;
  const usdc = opts.usdc ?? SEPOLIA_USDC;
  let raw: Hex;
  try {
    raw = await readDataRecord(client, opts.universalResolver, ensName, PAYMENT_PREFERENCE_KEY);
  } catch {
    return { token: usdc, source: 'default', reason: 'unresolved', raw: null };
  }
  return preferenceFromRecord(raw, chainId, usdc);
}

/** Pure part of readPaymentPreference, for tests and for records read elsewhere. */
export function preferenceFromRecord(raw: Hex, chainId: number, usdc: Address): PaymentPreference {
  if (raw === '0x') return { token: usdc, source: 'default', reason: 'unset', raw };
  const entries = decodePaymentPreference(raw);
  if (!entries) return { token: usdc, source: 'default', reason: 'malformed', raw };
  const token = preferredTokenOn(entries, chainId);
  if (!token) return { token: usdc, source: 'default', reason: 'no-entry-for-chain', raw };
  return { token, source: 'record', raw };
}
