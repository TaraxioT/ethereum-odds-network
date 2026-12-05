// Read ENS text records the only way ENSv2 allows: through the Universal Resolver.

import { encodeFunctionData, hexToBytes, parseAbi, decodeFunctionResult, type Hex, type PublicClient } from 'viem';
import { namehash } from 'viem/ens';
import { ensRecordHookAbi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';

const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);

/** DNS wire format back to a dotted name. */
export function dnsDecode(dns: Hex): string {
  const bytes = hexToBytes(dns);
  const labels: string[] = [];
  let i = 0;
  while (i < bytes.length && bytes[i] !== 0) {
    const len = bytes[i]!;
    labels.push(new TextDecoder().decode(bytes.slice(i + 1, i + 1 + len)));
    i += 1 + len;
  }
  return labels.join('.');
}

/** Text record `key` of `name` through the Universal Resolver, or null if unset/unresolvable. */
export async function readText(
  client: PublicClient,
  name: string,
  key: string,
  blockNumber?: bigint,
): Promise<string | null> {
  const data = encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(name), key] });
  try {
    const [res] = await client.readContract({
      address: SEPOLIA.universalResolver,
      abi: urAbi,
      functionName: 'resolve',
      args: [dnsEncode(name), data],
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    });
    const value = decodeFunctionResult({ abi: textAbi, functionName: 'text', data: res });
    return value === '' ? null : value;
  } catch {
    return null;
  }
}

/** The ENS name the record hook writes `account`'s record to, or null if unlinked. */
export async function linkedName(client: PublicClient, account: Hex): Promise<string | null> {
  const [resolver, dns] = await client.readContract({
    address: SEPOLIA.ensRecordHook,
    abi: ensRecordHookAbi,
    functionName: 'linkOf',
    args: [account],
  });
  if (/^0x0{40}$/i.test(resolver) || dns === '0x') return null;
  return dnsDecode(dns);
}
