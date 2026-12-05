// One-off move of every ENS name from the v1 record hook to v2 (Fable review 1), re-runnable.
//
//   pnpm tsx scripts/migrate-v2.ts prepare   grant the v2 hook `odds-record`, link each account in the v2 hook,
//                                             and make the relayer renounce its `odds-record` powers
//   pnpm tsx scripts/migrate-v2.ts carry     carry each record over from the v1 hook (only the difference since
//                                             the last carry, so it can run again)
//   pnpm tsx scripts/migrate-v2.ts finish    after the Worker runs on v2 and the v1 book is settled: carry once
//                                             more and revoke the v1 hook's role on every name
//   pnpm tsx scripts/migrate-v2.ts check     eth_call proof per name: the relayer can't write or re-grant
//                                             `odds-record`, the v2 hook can, kept keys still work
//
// Names come from the v1 hook's `Linked` events (names since unregistered are skipped). Signs with the cast
// keystores `sepolia-deployer` (resolver admin of the deployer-made names, v2 hook owner) and
// `sepolia-relayer` (admin of the names the Worker issued), empty passwords. Reads .env for SEPOLIA_RPC_URL.
// Never prints keys or the RPC URL.

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createPublicClient, encodeFunctionData, hexToBytes, http, keccak256, parseAbi, parseAbiItem, toBytes, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import deployment from '../deployments/sepolia.json' with { type: 'json' };
import { ensRecordHookAbi } from '../core/abi';
import { dnsEncode } from '../core/chain';
import { agentRegistrationKey } from '../worker/agents/records';
import { PEOPLE_KEEP_TEXT_KEYS, RENOUNCED_ROOT_ROLES, ROLE_SET_TEXT, admin, keyResource, lockReport, renounceAbi, renounceCalls } from '../worker/names/renounce';

for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
}
const RPC = process.env.SEPOLIA_RPC_URL!;
if (!RPC) throw new Error('SEPOLIA_RPC_URL missing');
const pc = createPublicClient({ chain: sepolia, transport: http(RPC, { retryCount: 3 }) });

const OLD_HOOK = deployment.previous[0]!.contracts.ensRecordHook as Hex;
const OLD_DEPLOY_BLOCK = BigInt(deployment.previous[0]!.deployBlock);
const NEW_HOOK = deployment.contracts.ensRecordHook as Hex;
const DEPLOYER = deployment.v2.deployer as Hex;
const RELAYER = deployment.v2.relayer as Hex;
const REGISTRY = deployment.ensParent.registry as Hex;
const ODDS = keyResource('odds-record');
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const registryAbi = parseAbi(['function getOwner(uint256 tokenId) view returns (address)', 'function getResolver(string label) view returns (address)']);

interface Name {
  name: string;
  label: string;
  account: Hex;
  resolver: Hex;
  dns: Hex;
  keep: string[];
}

function dnsDecode(h: Hex): string {
  const b = hexToBytes(h);
  const out: string[] = [];
  let i = 0;
  while (i < b.length && b[i] !== 0) {
    const n = b[i]!;
    out.push(new TextDecoder().decode(b.slice(i + 1, i + 1 + n)));
    i += 1 + n;
  }
  return out.join('.');
}

/** Text keys the relayer keeps writing on a name (never `odds-record`). */
function keepKeys(label: string): string[] {
  const agent = Object.values(deployment.agents as Record<string, { name: string; erc8004AgentId?: number; parent?: string }>).find((a) => a.name.split('.')[0] === label);
  if (!agent) return [...PEOPLE_KEEP_TEXT_KEYS];
  const keys = ['class', 'schema', 'settings'];
  if (agent.parent) keys.push('parent');
  if (agent.erc8004AgentId) keys.push(agentRegistrationKey(deployment.chainId, deployment.erc8004.identityRegistry as Hex, agent.erc8004AgentId));
  return keys;
}

async function names(): Promise<Name[]> {
  const logs = await pc.getLogs({
    address: OLD_HOOK,
    event: parseAbiItem('event Linked(address indexed account, address indexed resolver, bytes dnsName)'),
    fromBlock: OLD_DEPLOY_BLOCK,
    toBlock: 'latest',
  });
  const byAccount = new Map<string, Name>();
  type Agent = { name: string; owner: string; resolver: string; status?: string };
  const agents = Object.values(deployment.agents as Record<string, Agent>);
  for (const l of logs) {
    let name = dnsDecode(l.args.dnsName!);
    let resolver = l.args.resolver!;
    let dns = l.args.dnsName!;
    // An agent account keeps the name deployments/sepolia.json gives it (a second fleet loop once relinked one).
    const agent = agents.find((a) => same(a.owner, l.args.account!));
    if (agent && agent.name !== name) {
      console.log(`note: v1 hook links ${l.args.account} to ${name}; using ${agent.name} from deployments`);
      name = agent.name;
      resolver = agent.resolver as Hex;
      dns = dnsEncode(name);
    }
    if (agent?.status === 'pruned') {
      console.log(`skip ${name}: pruned`);
      byAccount.delete(l.args.account!.toLowerCase());
      continue;
    }
    const label = name.split('.')[0]!;
    byAccount.set(l.args.account!.toLowerCase(), { name, label, account: l.args.account!, resolver, dns, keep: keepKeys(label) });
  }
  const out: Name[] = [];
  for (const n of byAccount.values()) {
    const owner = await pc.readContract({ address: REGISTRY, abi: registryAbi, functionName: 'getOwner', args: [BigInt(keccak256(toBytes(n.label)))] });
    const current = await pc.readContract({ address: REGISTRY, abi: registryAbi, functionName: 'getResolver', args: [n.label] });
    if (same(owner, '0x0000000000000000000000000000000000000000') || !same(current, n.resolver)) {
      console.log(`skip ${n.name}: unregistered or on another resolver`);
      continue;
    }
    // Names the deployer made for people (maya, leo, priya, noor, probe): the relayer never had a role there.
    const isAgent = Object.values(deployment.agents as Record<string, { name: string }>).some((a) => a.name === n.name);
    if (!isAgent && ((await roles(n.resolver, 0n, DEPLOYER)) & admin(ROLE_SET_TEXT)) !== 0n) n.keep = [];
    out.push(n);
  }
  return out;
}

const roles = (resolver: Hex, resource: bigint, who: Hex) => pc.readContract({ address: resolver, abi: renounceAbi, functionName: 'roles', args: [resource, who] });

/** `cast send` from a keystore account; retries nonce races (the deployed Worker shares the relayer). */
function send(account: 'sepolia-deployer' | 'sepolia-relayer', to: Hex, data: Hex, label: string): string {
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const out = execFileSync('cast', ['send', to, data, '--account', account, '--password', '', '--rpc-url', RPC, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      const r = JSON.parse(out) as { transactionHash: string; gasUsed: string; status: string };
      const ok = Number(r.status) === 1;
      console.log(`  tx ${label} (${account.replace('sepolia-', '')}): ${r.transactionHash} gas ${Number(r.gasUsed)} ${ok ? 'ok' : 'REVERTED'}`);
      if (!ok) throw new Error(`${label} reverted`);
      return r.transactionHash;
    } catch (err) {
      const msg = String((err as { stderr?: string }).stderr ?? err).replaceAll(RPC, '<rpc>');
      if (/nonce|replacement|underpriced|already known/i.test(msg) && attempt < 5) {
        console.log(`  nonce race on ${label}, retrying`);
        execFileSync('sleep', [String(attempt * 3)]);
        continue;
      }
      throw new Error(`${label}: ${msg.split('\n').slice(-3).join(' ')}`);
    }
  }
  throw new Error(`${label}: gave up`);
}

async function prepare(list: Name[]) {
  for (const n of list) {
    console.log(`${n.name} (${n.account}) resolver ${n.resolver}`);
    const deployerRoot = await roles(n.resolver, 0n, DEPLOYER);
    const admin_ = (deployerRoot & admin(ROLE_SET_TEXT)) !== 0n ? 'sepolia-deployer' : 'sepolia-relayer';
    // 1. The v2 hook may write odds-record.
    if (((await roles(n.resolver, ODDS, NEW_HOOK)) & ROLE_SET_TEXT) === 0n) {
      const setter = encodeFunctionData({ abi: renounceAbi, functionName: 'setText', args: [n.dns, 'odds-record', ''] });
      send(admin_, n.resolver, encodeFunctionData({ abi: renounceAbi, functionName: 'grantSetterRoles', args: [setter, NEW_HOOK] }), `${n.label}:role(v2 hook)`);
    }
    // 2. The account is linked in the v2 hook (owner = deployer).
    const [linked] = await pc.readContract({ address: NEW_HOOK, abi: ensRecordHookAbi, functionName: 'linkOf', args: [n.account] });
    if (!same(linked, n.resolver)) {
      send('sepolia-deployer', NEW_HOOK, encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'link', args: [n.account, n.resolver, n.dns] }), `${n.label}:link(v2 hook)`);
    }
    // 3. The relayer gives up odds-record.
    const relayerRoot = await roles(n.resolver, 0n, RELAYER);
    if ((relayerRoot & RENOUNCED_ROOT_ROLES) !== 0n) {
      if (admin_ === 'sepolia-deployer') {
        // The deployer administers this resolver and lent the relayer root roles (house): take them back.
        const keep = n.keep.map((k) =>
          encodeFunctionData({ abi: renounceAbi, functionName: 'grantSetterRoles', args: [encodeFunctionData({ abi: renounceAbi, functionName: 'setText', args: [n.dns, k, ''] }), RELAYER] }),
        );
        const calls = [...keep, encodeFunctionData({ abi: renounceAbi, functionName: 'revokeRootRoles', args: [RENOUNCED_ROOT_ROLES, RELAYER] })];
        send('sepolia-deployer', n.resolver, encodeFunctionData({ abi: renounceAbi, functionName: 'multicall', args: [calls] }), `${n.label}:lock(by deployer)`);
      } else {
        const calls = renounceCalls({ dns: n.dns, relayer: RELAYER, deployer: DEPLOYER, keepTextKeys: n.keep });
        send('sepolia-relayer', n.resolver, encodeFunctionData({ abi: renounceAbi, functionName: 'multicall', args: [calls] }), `${n.label}:lock(relayer renounces)`);
      }
    }
  }
}

async function carry(list: Name[]) {
  const accounts = list.map((n) => n.account);
  console.log(`carry over ${accounts.length} records from the v1 hook (only what changed since the last carry)`);
  send('sepolia-deployer', NEW_HOOK, encodeFunctionData({ abi: hookCarryAbi, functionName: 'carryOver', args: [accounts] }), 'carryOver');
}

async function finish(list: Name[]) {
  await carry(list);
  for (const n of list) {
    if (((await roles(n.resolver, ODDS, OLD_HOOK)) & ROLE_SET_TEXT) === 0n) continue;
    send('sepolia-deployer', n.resolver, encodeFunctionData({ abi: renounceAbi, functionName: 'revokeRoles', args: [ODDS, ROLE_SET_TEXT, OLD_HOOK] }), `${n.label}:revoke(v1 hook)`);
  }
}

const hookCarryAbi = parseAbi(['function carryOver(address[] accounts)']);
const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);

async function oddsRecord(n: Name): Promise<string> {
  const { namehash, decodeFunctionResult } = await import('viem');
  try {
    const [res] = await pc.readContract({
      address: deployment.ens.universalResolver as Hex,
      abi: urAbi,
      functionName: 'resolve',
      args: [n.dns, encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(n.name), 'odds-record'] })],
    });
    return decodeFunctionResult({ abi: textAbi, functionName: 'text', data: res });
  } catch {
    return '(unresolvable)';
  }
}

async function check(list: Name[]) {
  let allOk = true;
  const caller = { call: (a: { account: Hex; to: Hex; data: Hex }) => pc.call(a) };
  for (const n of list) {
    const r = await lockReport(caller, n.resolver, n.dns, RELAYER, NEW_HOOK, n.keep);
    const [linked] = await pc.readContract({ address: NEW_HOOK, abi: ensRecordHookAbi, functionName: 'linkOf', args: [n.account] });
    const ok = r.ok && same(linked, n.resolver);
    allOk &&= ok;
    console.log(
      `${ok ? 'OK  ' : 'FAIL'} ${n.name.padEnd(30)} relayer: setText(odds-record) ${r.relayerCanWriteOddsRecord ? 'ALLOWED' : 'reverts'}, ` +
        `grant odds-record to itself ${r.relayerCanGrantOddsRecordToItself ? 'ALLOWED' : 'reverts'}, grant root text ${r.relayerCanGrantRootTextToItself ? 'ALLOWED' : 'reverts'}; ` +
        `v2 hook setText(odds-record) ${r.hookCanWriteOddsRecord ? 'ok' : 'REVERTS'}; linked ${same(linked, n.resolver) ? 'yes' : 'NO'}; ` +
        `kept ${Object.entries(r.kept).map(([k, v]) => `${k}=${v ? 'ok' : 'NO'}`).join(' ')}; odds-record "${await oddsRecord(n)}"`,
    );
  }
  console.log(allOk ? 'ALL NAMES OK' : 'SOME NAMES FAILED');
  if (!allOk) process.exitCode = 1;
}

const phase = process.argv[2];
if (phase === 'check-name') {
  // A name issued after the move (e.g. a fresh /dev/login user): read its link from the v2 hook.
  const label = process.argv[3]!;
  const name = `${label}.${deployment.ensParent.name}`;
  const resolver = await pc.readContract({ address: REGISTRY, abi: registryAbi, functionName: 'getResolver', args: [label] });
  const owner = await pc.readContract({ address: REGISTRY, abi: registryAbi, functionName: 'getOwner', args: [BigInt(keccak256(toBytes(label)))] });
  console.log(`${name}: owner ${owner}, resolver ${resolver}`);
  await check([{ name, label, account: owner, resolver, dns: dnsEncode(name), keep: keepKeys(label) }]);
  process.exit();
}
const list = await names();
console.log(`${list.length} names linked on the v1 hook ${OLD_HOOK}; v2 hook ${NEW_HOOK}`);
if (phase === 'prepare') await prepare(list);
else if (phase === 'carry') await carry(list);
else if (phase === 'finish') await finish(list);
else if (phase !== 'check') throw new Error('usage: migrate-v2.ts prepare|carry|finish|check|check-name <label>');
await check(list);
