// One-off setup (plan 07, D58): create the Hedera testnet account the server writes the owner's answers
// from (approve, say no, stop, restart), fund it with 10 HBAR from the owner account, and record it in
// deployments/hedera-testnet.json. Its key is AGENT_MNEMONIC index 600; the owner's own key never goes
// on the server. Run once: pnpm tsx scripts/hedera/desk-account.ts   Never prints keys.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { AccountCreateTransaction, Client, Hbar, PrivateKey } from '@hashgraph/sdk';
import { mnemonicToAccount } from 'viem/accounts';

for (const f of [process.env.ENV_FILE, '.dev.vars', '.env']) {
  if (f && existsSync(f)) process.loadEnvFile(f);
}
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};

const DESK_KEY_INDEX = 600;
const FILE = 'deployments/hedera-testnet.json';
const d = JSON.parse(readFileSync(FILE, 'utf8'));
if (d.desk) {
  console.log(`the desk account already exists: ${d.desk.accountId} (${d.desk.address})`);
  process.exit(0);
}

const hd = mnemonicToAccount(need('AGENT_MNEMONIC'), { addressIndex: DESK_KEY_INDEX });
const raw = hd.getHdKey().privateKey;
if (!raw) throw new Error('no key');
const key = PrivateKey.fromBytesECDSA(raw);
const ownerKey = PrivateKey.fromStringECDSA(need('HEDERA_PK').replace(/^0x/, ''));
const client = Client.forTestnet().setOperator(d.owner.accountId, ownerKey);

const tx = await new AccountCreateTransaction().setECDSAKeyWithAlias(key.publicKey).setInitialBalance(new Hbar(10)).execute(client);
const receipt = await tx.getReceipt(client);
const accountId = receipt.accountId?.toString();
if (!accountId) throw new Error(`no account id in the receipt (${receipt.status})`);
d.desk = { address: hd.address, accountId };
writeFileSync(FILE, `${JSON.stringify(d, null, 2)}\n`);
console.log(`desk account ${accountId} (${hd.address}) created with 10 HBAR; transaction ${tx.transactionId.toString()}`);
client.close();
