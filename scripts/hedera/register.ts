// D87: register both Hedera agents in the ERC-8004 IdentityRegistry on Hedera testnet, each from its OWN
// key (so each agent owns its entry), compute each one's HCS-14 id (UAID), record both in
// deployments/hedera-testnet.json (`identity`), and write one `identity` message per agent to the topic,
// paid for by that agent. Safe to re-run: an agent that already holds an entry is not registered again, and
// an agent whose identity message is already on the topic does not write another.
//
//   pnpm tsx scripts/hedera/register.ts        needs AGENT_MNEMONIC in .env (indexes 0 and 300). Never prints keys.
//
// The entry points to /api/hedera/agents/<leaf>/registration.json, which the Worker serves.
import { readFileSync, writeFileSync } from 'node:fs';
import { decodeEventLog, parseAbi } from 'viem';
import { HEDERA } from '../../core/hedera';
import {
  HEDERA_AGENTS,
  HEDERA_AGENT_ROLES,
  HEDERA_IDENTITY_REGISTRY,
  hederaRegistrationUrl,
  hederaUaid,
  type Registered,
} from '../../core/hedera-identity';
import { account, closeSdk, log, pub, publish, readTopic, send, short } from './lib';

const identityAbi = parseAbi([
  'function register(string agentURI) returns (uint256 agentId)',
  'function balanceOf(address owner) view returns (uint256)',
  'function ownerOf(uint256 tokenId) view returns (address)',
  'function tokenURI(uint256 tokenId) view returns (string)',
  'event Registered(uint256 indexed agentId, string agentURI, address indexed owner)',
  'event Transfer(address indexed from, address indexed to, uint256 indexed tokenId)',
]);

const FILE = 'deployments/hedera-testnet.json';
const d = JSON.parse(readFileSync(FILE, 'utf8'));
d.identity ??= { registry: HEDERA_IDENTITY_REGISTRY, chainId: HEDERA.chainId, agents: {} };
const save = () => writeFileSync(FILE, `${JSON.stringify(d, null, 2)}\n`);

/** An agent that already holds an entry: find its number from the registry's Transfer (mint) logs on the mirror node. */
async function existingEntry(owner: string): Promise<{ agentId: number; tx: string } | null> {
  const topic0 = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'; // Transfer
  const pad = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}`;
  const url = `${HEDERA.mirror}/contracts/${HEDERA_IDENTITY_REGISTRY}/results/logs?topic0=${topic0}&topic1=${pad('0x0000000000000000000000000000000000000000')}&topic2=${pad(owner)}&order=asc&limit=5`;
  const r = await fetch(url);
  if (!r.ok) return null;
  const body = (await r.json()) as { logs: Array<{ topics: string[]; transaction_hash: string }> };
  const first = body.logs[0];
  return first ? { agentId: Number(BigInt(first.topics[3]!)), tx: first.transaction_hash } : null;
}

for (const role of HEDERA_AGENT_ROLES) {
  const a = HEDERA_AGENTS[role];
  const me = account(role);
  if (me.address.toLowerCase() !== a.address.toLowerCase()) throw new Error(`${role}: AGENT_MNEMONIC gives ${me.address}, not ${a.address}`);
  const uri = hederaRegistrationUrl(a.leaf);

  let entry: { agentId: number; tx: string } | null = d.identity.agents[role] ?? null;
  if (!entry) {
    const held = await pub.readContract({ address: HEDERA_IDENTITY_REGISTRY, abi: identityAbi, functionName: 'balanceOf', args: [a.address] });
    if (held > 0n) entry = await existingEntry(a.address);
    if (held > 0n && !entry) throw new Error(`${role} holds ${held} entries but none was found on the mirror node`);
  }
  if (!entry) {
    log(`${role}: registering ${a.name} (${a.accountId}) -> ${uri}`);
    let receipt;
    for (let i = 0; ; i++) {
      try {
        receipt = await send(role, { to: HEDERA_IDENTITY_REGISTRY, abi: identityAbi, functionName: 'register', args: [uri] });
        break;
      } catch (e) {
        // The desk sends from the same accounts; a nonce clash is retried once.
        if (i >= 1 || !/nonce/i.test(short(e))) throw e;
        log(`${role}: ${short(e)}; retrying`);
      }
    }
    let agentId: number | null = null;
    for (const l of receipt.logs) {
      try {
        const ev = decodeEventLog({ abi: identityAbi, data: l.data, topics: l.topics });
        if (ev.eventName === 'Registered') agentId = Number(ev.args.agentId);
      } catch {
        // other events
      }
    }
    if (agentId === null) throw new Error(`${role}: no Registered event in ${receipt.transactionHash}`);
    entry = { agentId, tx: receipt.transactionHash };
  }
  const owner = await pub.readContract({ address: HEDERA_IDENTITY_REGISTRY, abi: identityAbi, functionName: 'ownerOf', args: [BigInt(entry.agentId)] });
  if (owner.toLowerCase() !== a.address.toLowerCase()) throw new Error(`${role}: entry #${entry.agentId} is owned by ${owner}`);
  const reg: Registered = { agentId: entry.agentId, tx: entry.tx, uaid: hederaUaid(a, entry.agentId) };
  d.identity.agents[role] = reg;
  save();
  log(`${role}: ERC-8004 agent #${reg.agentId} (${HEDERA.explorer}/transaction/${reg.tx}); ${reg.uaid}`);
}

// One identity message per agent on the topic, paid by the agent itself (so the network records it as the author).
const { entries } = await readTopic();
for (const role of HEDERA_AGENT_ROLES) {
  const reg = d.identity.agents[role] as Registered;
  const done = entries.some((e) => e.by === role && e.msg.t === 'identity' && e.msg.agentId === reg.agentId);
  if (done) {
    log(`${role}: identity message already on the topic`);
    continue;
  }
  const seq = await publish(role, {
    t: 'identity',
    agentId: reg.agentId,
    registry: `eip155:${HEDERA.chainId}:${HEDERA_IDENTITY_REGISTRY}`,
    uaid: reg.uaid,
    ens: HEDERA_AGENTS[role].name,
    tx: reg.tx,
  });
  log(`${role}: identity message #${seq} on topic ${HEDERA.topic}`);
}
closeSdk();
