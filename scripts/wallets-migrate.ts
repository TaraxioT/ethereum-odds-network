// One-off, idempotent: move every party the Worker acts for from the old seed-derived
// keys to Privy server wallets (decision D50). Run it again until it reports nothing to do;
// it reads the chain before every write.
//
//   1. POST /admin/wallets: the Worker creates or finds each Privy wallet (agent-<label>,
//      test-<n>, user-agent-<n>), moves people's agents' rows to the new address, and rewinds
//      each fleet agent's name steps to `link`, so the Worker itself re-links the hook,
//      rewrites addr(60) and the ENSIP-28 consent (signed by the new wallet), regrants the
//      record roles and rewrites the agent's own records.
//   2. Here, from the relayer (hook owner) and each resolver's admin: link the new address to the name,
//      unlink the old one, point addr(60) at the new wallet, revoke the old key's record roles
//      and clear its ENSIP-28 consent record.
//   3. Here, from each old key (last use of the old seed): claim anything OddsBook holds,
//      move all USDC to the new wallet, hand the ERC-8004 identity to it, and send the
//      leftover Sepolia ETH back to the relayer.
//
// The name tokens stay where they are: this registry refuses transfers
// (TransferUnsafeUntilRegistryIsEmancipated), and a token grants no record rights anyway.
// The odds-record history stays on the name; the hook counts per address, so the record
// keeps the old wallet's line until the new wallet's first settled bet.
//
// Usage: ENV_FILE=../path/.env npx tsx scripts/wallets-migrate.ts [--base-url https://...] [--dry]
// Env: SEPOLIA_RPC_URL, ADMIN_TOKEN, AGENT_MNEMONIC (the old seed, read only by this script), and the
// Privy secrets (PRIVY_APP_ID or APP_ID, PRIVY_APP_SECRET or APP_SECRECT, PRIVY_AUTHORIZATION_KEY)
// to sign people's agents' new ENSIP-28 consents.
// Needs foundry's `cast` and the `sepolia-relayer` and `sepolia-deployer` keystores (the deployer
// administers the first test people's resolvers). Never prints keys.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatEther,
  formatUnits,
  http,
  namehash,
  parseAbi,
  type Account,
  type Hex,
} from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { ensRecordHookAbi, erc20Abi, oddsBookAbi } from '../core/abi';
import { SEPOLIA, dnsEncode } from '../core/chain';
import deployment from '../deployments/sepolia.json';
import { AGENT_DATA_KEYS, AGENT_TEXT_KEYS, CONSENT_FOR, accountsKey, accountsValue, consentKey, consentTypedData, consentValue } from '../worker/agents/records';
import { privy } from '../worker/wallets/privy';
import { findByExternalId } from '../worker/wallets/send';

/** As POST /admin/wallets answers (worker/wallets/migrate.ts). */
interface MigrationParty {
  kind: 'agent' | 'test-user' | 'user-agent';
  label: string;
  wallet: string;
  address: Hex;
  previous?: string | null;
  n?: number;
  status?: string;
}

function loadEnv(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (m) out[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
    }
  } catch {
    /* none */
  }
  return { ...out, ...(process.env as Record<string, string>) };
}

const argv = process.argv.slice(2);
const env = loadEnv(process.env.ENV_FILE ?? '.env');
const baseUrl = argv.includes('--base-url') ? argv[argv.indexOf('--base-url') + 1]! : 'https://odds-network.mathew.workers.dev';
const dry = argv.includes('--dry');
for (const k of ['SEPOLIA_RPC_URL', 'ADMIN_TOKEN', 'AGENT_MNEMONIC', 'PRIVY_AUTHORIZATION_KEY']) if (!env[k]) throw new Error(`${k} missing`);

const transport = http(env.SEPOLIA_RPC_URL, { timeout: 30_000 });
const pc = createPublicClient({ chain: sepolia, transport });
const say = (s: string) => console.log(s);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const ZERO = '0x0000000000000000000000000000000000000000';

function keystoreAccount(name: string): Account {
  const out = execFileSync('cast', ['wallet', 'decrypt-keystore', name, '--unsafe-password', ''], { encoding: 'utf8' });
  const key = /0x[0-9a-fA-F]{64}/.exec(out)?.[0];
  if (!key) throw new Error(`could not read the ${name} keystore`);
  return privateKeyToAccount(key as Hex);
}
const relayerAccount = () => keystoreAccount('sepolia-relayer');
let deployer: Account | null = null;

/** The key that administers a resolver: the relayer (agents, names issued at runtime) or the deployer (the first test people). */
async function resolverAdmin(resolver: Hex, dns: Hex, relayer: Account): Promise<Account> {
  const probe = encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, 60n, relayer.address] });
  if (await pc.call({ account: relayer.address, to: resolver, data: probe }).then(() => true, () => false)) return relayer;
  deployer ??= keystoreAccount('sepolia-deployer');
  if (await pc.call({ account: deployer.address, to: resolver, data: probe }).then(() => true, () => false)) return deployer;
  throw new Error(`neither the relayer nor the deployer administers resolver ${resolver}`);
}

/** Whoever can send this revoke: the resolver's admin, else the relayer, else the deployer. */
async function revokerFor(resolver: Hex, data: Hex, admin: Account, relayer: Account): Promise<Account> {
  deployer ??= keystoreAccount('sepolia-deployer');
  for (const who of [admin, relayer, deployer]) {
    if (await pc.call({ account: who.address, to: resolver, data }).then(() => true, () => false)) return who;
  }
  throw new Error(`nobody we hold can revoke on resolver ${resolver}`);
}

const resolverAbi = parseAbi([
  'function setAddress(bytes name, uint256 coinType, bytes addressBytes)',
  'function setText(bytes name, string key, string value)',
  'function setData(bytes name, string key, bytes value)',
  'function decodeSetter(bytes setter) pure returns (bytes arg, uint256 resource, uint256 roleBitmap)',
  'function roles(uint256 resource, address account) view returns (uint256)',
  'function revokeRoles(uint256 resource, uint256 roleBitmap, address account) returns (bool)',
  'function grantSetterRoles(bytes setter, address account) returns (bool)',
  'function resolve(bytes name, bytes data) view returns (bytes)',
  'function addr(bytes32 node, uint256 coinType) view returns (bytes)',
]);
const registryAbi = parseAbi(['function getResolver(string label) view returns (address)']);
const erc721Abi = parseAbi(['function ownerOf(uint256 id) view returns (address)', 'function transferFrom(address from, address to, uint256 id)']);
const IDENTITY = deployment.erc8004.identityRegistry as Hex;

const creds = { PRIVY_APP_ID: env.PRIVY_APP_ID ?? env.APP_ID!, PRIVY_APP_SECRET: env.PRIVY_APP_SECRET ?? env.APP_SECRECT!, PRIVY_AUTHORIZATION_KEY: env.PRIVY_AUTHORIZATION_KEY! };

/** An ENSIP-28 consent signed by a Privy server wallet (eth_signTypedData_v4, as worker/wallets signTypedData). */
async function privySignConsent(label: string, name: string, address: Hex, expiresAt: bigint): Promise<Hex> {
  const w = await findByExternalId(creds, label);
  if (!w) throw new Error(`no Privy wallet ${label}`);
  const typed = consentTypedData(name, SEPOLIA.chainId, SEPOLIA.chainId, address, expiresAt);
  const typedData = JSON.parse(
    JSON.stringify({ domain: typed.domain, types: { ...typed.types, EIP712Domain: [{ name: 'name', type: 'string' }, { name: 'version', type: 'string' }, { name: 'chainId', type: 'uint256' }] }, message: typed.message, primary_type: typed.primaryType }, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
  ) as Record<string, unknown>;
  const res = await privy<{ data: { signature: Hex } }>(creds, { method: 'POST', path: `/v1/wallets/${w.id}/rpc`, body: { method: 'eth_signTypedData_v4', params: { typed_data: typedData } }, signed: true });
  return res.data.signature;
}

async function send(account: Account, to: Hex, data: Hex, what: string, value?: bigint): Promise<Hex | null> {
  if (dry) {
    say(`    [dry] ${what}`);
    return null;
  }
  const wc = createWalletClient({ account, chain: sepolia, transport });
  for (let attempt = 1; ; attempt++) {
    try {
      const hash = await wc.sendTransaction({ account, to, data, chain: sepolia, ...(value ? { value } : {}) });
      const r = await pc.waitForTransactionReceipt({ hash, timeout: 180_000 });
      say(`    ${what}: https://sepolia.etherscan.io/tx/${hash} (${r.status})`);
      if (r.status !== 'success') throw new Error(`${what} reverted`);
      return hash;
    } catch (err) {
      const msg = String(err);
      if (attempt < 4 && /nonce|replacement|underpriced/i.test(msg)) {
        await new Promise((r) => setTimeout(r, 3_000 * attempt));
        continue;
      }
      throw err;
    }
  }
}

/** Old HD index of a party under the D41 ranges. */
function oldIndex(p: MigrationParty): number | null {
  if (p.kind === 'test-user') return 1000 + p.n!;
  if (p.kind === 'user-agent') return 100000 + p.n!;
  const a = (deployment.agents as Record<string, { index?: number }>)[p.label];
  return a?.index ?? null;
}

async function main() {
  const relayer = relayerAccount();
  say(`relayer ${relayer.address}${dry ? ' (dry run)' : ''}`);
  const res = await fetch(`${baseUrl}/admin/wallets`, { method: 'POST', headers: { authorization: `Bearer ${env.ADMIN_TOKEN}` } });
  if (!res.ok) throw new Error(`/admin/wallets ${res.status}: ${await res.text()}`);
  const { parties } = (await res.json()) as { parties: MigrationParty[] };
  const houseOld = mnemonicToAccount(env.AGENT_MNEMONIC!, { addressIndex: 0 }).address;
  const summary: Array<Record<string, unknown>> = [];

  for (const p of parties) {
    const idx = oldIndex(p);
    const name = `${p.label}.${SEPOLIA.ensParent}`;
    say(`\n${name} (${p.kind}) -> ${p.wallet} ${p.address}`);
    if (idx === null) {
      say('    no old key known (created after D50): nothing to move');
      continue;
    }
    const old = mnemonicToAccount(env.AGENT_MNEMONIC!, { addressIndex: idx });
    if (same(old.address, p.address)) continue;
    const dns = dnsEncode(name);
    // People's agents live in the nested agent registry (<leaf>.agent.<parent>, stored as "<leaf>.agent").
    const nested = p.label.endsWith('.agent');
    const resolver = (await pc.readContract({
      address: nested ? SEPOLIA.agentRegistry : SEPOLIA.userRegistry,
      abi: registryAbi,
      functionName: 'getResolver',
      args: [nested ? p.label.slice(0, -'.agent'.length) : p.label],
    })) as Hex;
    const pruned = p.status === 'pruned' || same(resolver, ZERO);

    // 2. Names, records and roles (relayer as hook owner; the resolver's admin for records).
    if (!pruned) {
      const admin = await resolverAdmin(resolver, dns, relayer);
      const [linked] = await pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'linkOf', args: [p.address] });
      if (!same(linked, resolver)) await send(relayer, SEPOLIA.ensRecordHook, encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'link', args: [p.address, resolver, dns] }), 'hook link new');
      const addrNow = await pc
        .readContract({ address: resolver, abi: resolverAbi, functionName: 'resolve', args: [dns, encodeFunctionData({ abi: resolverAbi, functionName: 'addr', args: [namehash(name), 60n] })] })
        .catch(() => '0x' as Hex);
      if (!addrNow.toLowerCase().includes(p.address.slice(2).toLowerCase())) {
        await send(admin, resolver, encodeFunctionData({ abi: resolverAbi, functionName: 'setAddress', args: [dns, 60n, p.address] }), 'addr(60) -> new wallet');
      }
      const setters: Array<{ who: Hex; setter: Hex; key: string }> = [];
      if (p.kind === 'agent' || p.kind === 'user-agent') {
        for (const key of AGENT_TEXT_KEYS) setters.push({ who: old.address, key, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, ''] }) });
        for (const key of AGENT_DATA_KEYS) setters.push({ who: old.address, key, setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, key, '0x'] }) });
        if (p.kind === 'agent' && p.label !== 'house') setters.push({ who: houseOld, key: 'settings', setter: encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, 'settings', ''] }) });
      }
      for (const s of setters) {
        const [, resource, bitmap] = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'decodeSetter', args: [s.setter] });
        const have = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [resource, s.who] });
        if ((have & bitmap) !== 0n) {
          // The admin of one role may not admin another (the relayer lacks some), so pick per revoke.
          const data = encodeFunctionData({ abi: resolverAbi, functionName: 'revokeRoles', args: [resource, have & bitmap, s.who] });
          const by = await revokerFor(resolver, data, admin, relayer);
          await send(by, resolver, data, `revoke ${s.key} from ${same(s.who, houseOld) ? 'old house key' : 'old key'}`);
        }
      }
      // People's agents: the new wallet gets the record roles the old key had, and its own ENSIP-28
      // listing and consent (signed by the new Privy wallet). Fleet agents get both from the Worker's
      // grants and records steps.
      if (p.kind === 'user-agent') {
        for (const s of setters) {
          const [, resource, bitmap] = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'decodeSetter', args: [s.setter] });
          const have = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [resource, p.address] });
          if ((have & bitmap) !== bitmap) await send(admin, resolver, encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [s.setter, p.address] }), `grant ${s.key} to the new wallet`);
        }
        const newKey = consentKey(SEPOLIA.chainId, p.address);
        const call = encodeFunctionData({ abi: parseAbi(['function data(bytes32 node, string key) view returns (bytes)']), functionName: 'data', args: [namehash(name), newKey] });
        const have = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'resolve', args: [dns, call] }).catch(() => '0x' as Hex);
        if (have.length <= 130) {
          const expiresAt = BigInt(Math.floor(Date.now() / 1000)) + CONSENT_FOR;
          const signature = dry ? ('0x' as Hex) : await privySignConsent(p.wallet, name, p.address, expiresAt);
          await send(admin, resolver, encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, accountsKey(SEPOLIA.chainId), accountsValue([p.address])] }), 'ENSIP-28 accounts -> new wallet');
          await send(admin, resolver, encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, newKey, consentValue(expiresAt, signature)] }), 'ENSIP-28 consent signed by the new wallet');
        }
      }
      // The old key's ENSIP-28 consent record (fleet agents' new one is written by the Worker's records step).
      const oldKey = consentKey(SEPOLIA.chainId, old.address);
      const consentCall = encodeFunctionData({ abi: parseAbi(['function data(bytes32 node, string key) view returns (bytes)']), functionName: 'data', args: [namehash(name), oldKey] });
      const raw = await pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'resolve', args: [dns, consentCall] }).catch(() => '0x' as Hex);
      if (raw.length > 130) await send(admin, resolver, encodeFunctionData({ abi: resolverAbi, functionName: 'setData', args: [dns, oldKey, '0x'] }), 'clear the old key consent');
    }
    const [oldLinked] = await pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'linkOf', args: [old.address] });
    if (!same(oldLinked, ZERO)) await send(relayer, SEPOLIA.ensRecordHook, encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'unlink', args: [old.address] }), 'hook unlink old');

    // 3. Money and identity (old key, last use).
    const claimable = await pc.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claimable', args: [old.address] });
    if (claimable > 0n) await send(old, SEPOLIA.oddsBook, encodeFunctionData({ abi: oddsBookAbi, functionName: 'claim' }), `claim ${formatUnits(claimable, 6)} USDC held`);
    const usdc = await pc.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [old.address] });
    if (usdc > 0n) await send(old, SEPOLIA.usdc, encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [p.address, usdc] }), `move ${formatUnits(usdc, 6)} USDC`);
    const agentId = (deployment.agents as Record<string, { erc8004AgentId?: number }>)[p.label]?.erc8004AgentId;
    if (p.kind === 'agent' && agentId !== undefined) {
      const owner = await pc.readContract({ address: IDENTITY, abi: erc721Abi, functionName: 'ownerOf', args: [BigInt(agentId)] });
      if (same(owner, old.address)) await send(old, IDENTITY, encodeFunctionData({ abi: erc721Abi, functionName: 'transferFrom', args: [old.address, p.address, BigInt(agentId)] }), `ERC-8004 #${agentId} -> new wallet`);
    }
    const eth = await pc.getBalance({ address: old.address });
    // Leave 0.001 ETH behind: the wallet's max fee per gas runs well above getGasPrice().
    const fee = 10n ** 15n;
    if (eth > fee * 2n) await send(old, relayer.address as Hex, '0x', `return ${formatEther(eth - fee)} ETH to the relayer`, eth - fee);
    summary.push({ name, kind: p.kind, wallet: p.wallet, address: p.address, old: old.address });
  }

  // Record the new wallets next to the names.
  if (!dry) {
    const file = new URL('../deployments/sepolia.json', import.meta.url);
    const json = JSON.parse(readFileSync(file, 'utf8')) as { agents: Record<string, Record<string, unknown>>; people: Record<string, Record<string, unknown>> };
    for (const p of parties) {
      const row = p.kind === 'agent' ? json.agents[p.label] : p.kind === 'test-user' ? json.people[p.label] : undefined;
      if (row) {
        row.wallet = p.address;
        row.privyWallet = p.wallet;
      }
    }
    writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
  }
  say(`\nmoved ${summary.length} parties. The Worker finishes each agent's records on its next ticks; check /admin/status and /admin/fleet/names.`);
}

main().catch((err) => {
  console.error(String(err).slice(0, 800));
  process.exit(1);
});
