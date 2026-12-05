// Issue a child agent as a nested ENS name, e.g. kite.touch.odds-zzcvgh.eth, through the same function the
// agent mind calls (worker/names/lineage.ts issueChildName), then read it back through the Universal Resolver.
//
// Run: RELAYER_PRIVATE_KEY=$(cast wallet private-key --account sepolia-relayer --password '') \
//        npx tsx --import ./scripts/ens/cf-stub.mjs scripts/ens/issue-child.ts <parent name> <label> <HD index for the child's wallet> "<thesis>"
// Reads SEPOLIA_RPC_URL and AGENT_MNEMONIC from .env. Never prints keys.

import { readFileSync } from 'node:fs';
import { mnemonicToAccount } from 'viem/accounts';
import { issueChildName } from '../../worker/names/lineage';
import { ensAddress, ensText } from '../../worker/live/ens';

const fileEnv: Record<string, string> = {};
for (const line of readFileSync('.env', 'utf8').split('\n')) {
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
  if (m) fileEnv[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
}
const env = { ...fileEnv, ...process.env } as unknown as Env;
const [parent, label, index, thesis] = process.argv.slice(2);
if (!parent || !label || !index || !thesis) throw new Error('usage: issue-child.ts <parent> <label> <index> "<thesis>"');
const address = mnemonicToAccount((env as unknown as Record<string, string>).AGENT_MNEMONIC!, { addressIndex: Number(index) }).address;

const res = await issueChildName(env, { parent, label, address, thesis });
console.log(JSON.stringify({ name: res.name, resolver: res.resolver, registry: res.registry, txs: res.txs }, null, 2));
console.log('UR addr:', await ensAddress(env, res.name));
for (const key of ['class', 'parent', 'thesis']) console.log(`UR ${key}:`, (await ensText(env, res.name, key)).value);
