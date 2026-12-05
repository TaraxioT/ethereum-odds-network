// ENS reads, only through the Universal Resolver: resolve(dnsName, calldata) -> (bytes, resolver).

import { decodeFunctionResult, encodeFunctionData, namehash, parseAbi } from 'viem';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import type { Hex } from '../../core/types';
import { publicClient } from './clients';

const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const recordAbi = parseAbi([
  'function addr(bytes32 node) view returns (address)',
  'function text(bytes32 node, string key) view returns (string)',
]);

async function resolve(env: Env, name: string, data: Hex): Promise<{ result: Hex; resolver: Hex }> {
  const [result, resolver] = await publicClient(env).readContract({
    address: SEPOLIA.universalResolver,
    abi: urAbi,
    functionName: 'resolve',
    args: [dnsEncode(name), data],
  });
  return { result, resolver };
}

/** addr(60) of `name`, or null when it doesn't resolve. */
export async function ensAddress(env: Env, name: string): Promise<Hex | null> {
  try {
    const { result } = await resolve(env, name, encodeFunctionData({ abi: recordAbi, functionName: 'addr', args: [namehash(name)] }));
    const a = decodeFunctionResult({ abi: recordAbi, functionName: 'addr', data: result });
    return /^0x0{40}$/i.test(a) ? null : a;
  } catch {
    return null;
  }
}

/** A text record of `name` plus the resolver the Universal Resolver used. */
export async function ensText(env: Env, name: string, key: string): Promise<{ value: string; resolver: Hex }> {
  const { result, resolver } = await resolve(env, name, encodeFunctionData({ abi: recordAbi, functionName: 'text', args: [namehash(name), key] }));
  return { value: decodeFunctionResult({ abi: recordAbi, functionName: 'text', data: result }), resolver };
}
