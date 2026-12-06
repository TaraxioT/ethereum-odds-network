// The indexer's view of the chain: block number, logs, block times and ENS
// text records through the Universal Resolver. One interface so tests can use
// a fake chain; `viemChain` is the real one over the chain's RPC secret.

import { BaseError, ContractFunctionRevertedError, createPublicClient, decodeFunctionResult, encodeFunctionData, http, namehash, parseAbi, type Hex } from 'viem';
import { dnsEncode, CHAIN } from '../../core/chain';
import { viemChain as chain } from '../../core/deployment';
import { DEFAULT_RPC, chainRpc } from '../rpc';
import { INDEXED_ADDRESSES, type RawLog } from './decode';

export interface ChainReader {
  blockNumber(): Promise<bigint>;
  /** Logs of both OddsBooks, both EnsRecordHooks and Titles in [from, to], in chain order. */
  logs(from: bigint, to: bigint): Promise<RawLog[]>;
  /** Block timestamp in seconds. */
  blockTime(block: bigint): Promise<number>;
  /** ENS text record via the Universal Resolver (at `block` when given), or null if unset or unresolvable. Throws on RPC failure. */
  text(name: string, key: string, block?: bigint): Promise<string | null>;
}

const universalResolverAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);

export function viemChain(env: Env): ChainReader {
  const client = createPublicClient({ chain, transport: http(chainRpc(env) || DEFAULT_RPC, { timeout: 10_000, retryCount: 1 }) });
  const times = new Map<bigint, number>();
  return {
    blockNumber: () => client.getBlockNumber({ cacheTime: 0 }),
    async logs(from, to) {
      const logs = await client.getLogs({ address: [...INDEXED_ADDRESSES], fromBlock: from, toBlock: to });
      return logs
        .filter((l) => !l.removed && l.transactionHash && l.blockNumber !== null && l.logIndex !== null)
        .map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, blockNumber: l.blockNumber!, transactionHash: l.transactionHash!, logIndex: l.logIndex! }))
        .sort((a, b) => (a.blockNumber === b.blockNumber ? a.logIndex - b.logIndex : a.blockNumber < b.blockNumber ? -1 : 1));
    },
    async blockTime(block) {
      const hit = times.get(block);
      if (hit !== undefined) return hit;
      const b = await client.getBlock({ blockNumber: block });
      const t = Number(b.timestamp);
      if (times.size > 1_000) times.clear();
      times.set(block, t);
      return t;
    },
    async text(name, key, block) {
      try {
        const data = encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(name), key] });
        const [result] = await client.readContract({
          address: CHAIN.universalResolver,
          abi: universalResolverAbi,
          functionName: 'resolve',
          args: [dnsEncode(name), data],
          ...(block !== undefined ? { blockNumber: block } : {}),
        });
        const value = decodeFunctionResult({ abi: textAbi, functionName: 'text', data: result });
        return value === '' ? null : value;
      } catch (err) {
        // A revert means no resolver or no record; anything else (RPC down) is thrown so it isn't cached.
        if (err instanceof BaseError && err.walk((e) => e instanceof ContractFunctionRevertedError)) return null;
        throw err;
      }
    },
  };
}
