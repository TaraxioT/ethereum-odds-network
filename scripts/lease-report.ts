// Read-only lease report: every agent name the record hooks linked, with its ENS lease end (UTC),
// owner, resolver and odds-record, and the record hook's own counters for the linked wallet.
// Sends no transactions. Usage: npx tsx scripts/lease-report.ts [cutoff ISO time]
// RPC: SEPOLIA_RPC_URL, else the public Sepolia node.

import { createPublicClient, decodeEventLog, decodeFunctionResult, encodeFunctionData, http, keccak256, namehash, parseAbi, toBytes, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import { ensRecordHookAbi } from '../core/abi';
import { SEPOLIA, dnsEncode } from '../core/chain';
import deployment from '../deployments/sepolia.json';

const RPC = process.env.SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
const cutoff = new Date(process.argv[2] ?? '2026-12-06T17:30:00Z').getTime();
const pc = createPublicClient({ chain: sepolia, transport: http(RPC, { timeout: 20_000, retryCount: 2 }) });

const PARENT = deployment.ensParent.name;
const hooks = [SEPOLIA.ensRecordHook, ...(SEPOLIA.previousHook ? [SEPOLIA.previousHook] : []), deployment.legacy.ensRecordHook] as Hex[];
const registryAbi = parseAbi([
  'function getExpiry(uint256 anyId) view returns (uint64)',
  'function getOwner(uint256 tokenId) view returns (address)',
  'function getResolver(string label) view returns (address)',
  'function getSubregistry(string label) view returns (address)',
]);
const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);
const labelHash = (l: string) => BigInt(keccak256(toBytes(l)));

function dnsDecode(hex: Hex): string {
  const b = Buffer.from(hex.slice(2), 'hex');
  const out: string[] = [];
  for (let i = 0; i < b.length && b[i] !== 0; ) {
    const n = b[i]!;
    out.push(b.subarray(i + 1, i + 1 + n).toString('utf8'));
    i += n + 1;
  }
  return out.join('.');
}

async function linked(): Promise<Map<string, Hex>> {
  const head = await pc.getBlockNumber();
  const out = new Map<string, Hex>();
  const step = 40_000n;
  for (let from = BigInt(deployment.deployBlock); from <= head; from += step) {
    const to = from + step - 1n < head ? from + step - 1n : head;
    const logs = await pc.getLogs({ address: hooks, fromBlock: from, toBlock: to });
    for (const l of logs) {
      try {
        const ev = decodeEventLog({ abi: ensRecordHookAbi, topics: l.topics as [Hex, ...Hex[]], data: l.data });
        if (ev.eventName !== 'Linked') continue;
        const a = ev.args as { account: Hex; dnsName: Hex };
        out.set(dnsDecode(a.dnsName), a.account); // the latest link wins (a wallet change re-links)
      } catch {
        /* another event */
      }
    }
  }
  return out;
}

async function text(name: string, key: string): Promise<string | null> {
  try {
    const [res] = await pc.readContract({ address: deployment.ens.universalResolver as Hex, abi: urAbi, functionName: 'resolve', args: [dnsEncode(name), encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(name), key] })] });
    return decodeFunctionResult({ abi: textAbi, functionName: 'text', data: res }) || null;
  } catch {
    return null;
  }
}

async function lease(name: string): Promise<{ registry: Hex; expiry: number; owner: Hex; resolver: Hex } | null> {
  const labels = name.slice(0, -(PARENT.length + 1)).split('.').reverse();
  let registry = deployment.ensParent.registry as Hex;
  for (const l of labels.slice(0, -1)) {
    registry = await pc.readContract({ address: registry, abi: registryAbi, functionName: 'getSubregistry', args: [l] });
    if (/^0x0{40}$/i.test(registry)) return null;
  }
  const leaf = labels.at(-1)!;
  const [expiry, owner, resolver] = await Promise.all([
    pc.readContract({ address: registry, abi: registryAbi, functionName: 'getExpiry', args: [labelHash(leaf)] }),
    pc.readContract({ address: registry, abi: registryAbi, functionName: 'getOwner', args: [labelHash(leaf)] }),
    pc.readContract({ address: registry, abi: registryAbi, functionName: 'getResolver', args: [leaf] }),
  ]);
  return { registry, expiry: Number(expiry), owner, resolver };
}

async function main(): Promise<void> {
  const names = await linked();
  const block = await pc.getBlock();
  console.log(`block ${block.number} at ${new Date(Number(block.timestamp) * 1000).toISOString()}; cutoff ${new Date(cutoff).toISOString()}`);
  const rows = [];
  for (const [name, account] of names) {
    if (!name.endsWith(`.${PARENT}`)) continue;
    const cls = await text(name, 'class');
    const l = await lease(name).catch(() => null);
    const [odds, hookRec] = await Promise.all([
      text(name, 'odds-record'),
      pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'records', args: [account] }).catch(() => null),
    ]);
    rows.push({
      name,
      class: cls,
      account,
      expiryUtc: l && l.expiry ? new Date(l.expiry * 1000).toISOString() : null,
      beforeCutoff: l ? l.expiry * 1000 < cutoff : null,
      expired: l ? l.expiry * 1000 <= Number(block.timestamp) * 1000 : null,
      ownerZero: l ? /^0x0{40}$/i.test(l.owner) : null,
      resolverZero: l ? /^0x0{40}$/i.test(l.resolver) : null,
      oddsRecord: odds,
      hookRecord: hookRec ? (hookRec as readonly unknown[]).map(String).join(' ') : null,
    });
  }
  rows.sort((a, b) => String(a.expiryUtc).localeCompare(String(b.expiryUtc)));
  console.log(JSON.stringify(rows, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
