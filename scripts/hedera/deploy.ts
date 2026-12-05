// Deploys the Hedera testnet side and sets up the two agents. Run: pnpm hedera:deploy
// Safe to run again: every step that is already recorded in deployments/hedera-testnet.json is skipped.
//   1. TestUSD (a test dollar), OddsBook (unchanged) and ChainlinkAtTimeSource; the source is allow-listed.
//   2. The quoter and the AI agent each get HBAR for fees and test dollars, and approve the book.
//   3. The HCS topic the agents log to. Only the owner and the two agents can write to it, and nobody
//      can change or delete it afterwards (it has no admin key).
//   4. Any agent low on HBAR is topped up (this step runs every time).
// Env (from .env): HEDERA_PK (the funded testnet account; owner and treasury), AGENT_MNEMONIC (the agents).
// Never prints keys.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Client, KeyList, PrivateKey, TopicCreateTransaction } from '@hashgraph/sdk';
import {
  createPublicClient,
  createWalletClient,
  encodeDeployData,
  erc20Abi,
  formatEther,
  http,
  maxUint256,
  parseEther,
  type Abi,
  type Account,
  type Hash,
  type Hex,
} from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';

for (const f of [process.env.ENV_FILE, '.dev.vars', '.env']) {
  if (f && existsSync(f)) process.loadEnvFile(f);
}
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};

const FILE = 'deployments/hedera-testnet.json';
const MIRROR = 'https://testnet.mirrornode.hedera.com/api/v1';
// Chainlink price feeds on Hedera testnet (8 decimals), checked live on 5 December 2026.
const FEEDS = {
  'HBAR/USD': '0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a',
  'BTC/USD': '0x058fE79CB5775d4b167920Ca6036B824805A9ABd',
  'ETH/USD': '0xb9d461e0b962aF219866aDfA7DD19C52bB9871b9',
} as const;
const KEY_INDEX = { quoter: 0, aiAgent: 300 } as const; // AGENT_MNEMONIC indexes (D46)
const FEE_BPS = 100; // 1% of the pot
const MAX_POT = 100_000_000n; // $100: the contract's own cap on one bet
const GRACE = 3600n; // 1 hour to name the round before a bet refunds
const MAX_AGE = 25n * 3600n; // a price older than this at the bell refunds
const AGENT_HBAR = parseEther('30');
const AGENT_USD = 1_000_000_000n; // $1,000 test dollars each
const TOP_UP_BELOW = parseEther('40'); // one bet (post, take, settle) costs about 1.1 HBAR in fees
const TOP_UP = parseEther('100');

type Deployment = {
  chainId: number;
  network: string;
  rpc: string;
  mirror: string;
  explorer: string;
  contracts: Partial<Record<'testUsd' | 'oddsBook' | 'chainlinkAtTimeSource', Hex>>;
  feeds: typeof FEEDS;
  owner?: { address: Hex; accountId: string };
  agents: Partial<Record<keyof typeof KEY_INDEX, { address: Hex; index: number; accountId?: string; ready?: boolean }>>;
  decisionTopic?: string;
  txs: Record<string, Hash>;
};

const d: Deployment = existsSync(FILE)
  ? (JSON.parse(readFileSync(FILE, 'utf8')) as Deployment)
  : {
      chainId: hederaTestnet.id,
      network: 'hedera-testnet',
      rpc: hederaTestnet.rpcUrls.default.http[0],
      mirror: MIRROR,
      explorer: 'https://hashscan.io/testnet',
      contracts: {},
      feeds: FEEDS,
      agents: {},
      txs: {},
    };
const save = () => writeFileSync(FILE, `${JSON.stringify(d, null, 2)}\n`);

const transport = http(d.rpc, { retryCount: 5, retryDelay: 1500 });
const pub = createPublicClient({ chain: hederaTestnet, transport });
const pk = need('HEDERA_PK');
const owner = privateKeyToAccount((pk.startsWith('0x') ? pk : `0x${pk}`) as Hex);
const agent = (index: number) => mnemonicToAccount(need('AGENT_MNEMONIC'), { addressIndex: index });
const wallet = (account: Account) => createWalletClient({ account, chain: hederaTestnet, transport });

const artifact = (path: string, name: string) =>
  JSON.parse(readFileSync(`contracts/out/${path}/${name}.json`, 'utf8')) as { abi: Abi; bytecode: { object: Hex } };

/** Hedera bills at least 80% of the gas limit, so the estimate gets a small margin and no more. */
const withMargin = (gas: bigint) => (gas * 115n) / 100n;

async function mined(hash: Hash, label: string) {
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 120_000, pollingInterval: 2_000 });
  if (r.status !== 'success') throw new Error(`${label} failed: ${hash}`);
  d.txs[label] = hash;
  save();
  console.log(`  ${label}: ${d.explorer}/transaction/${hash}`);
  return r;
}

async function deploy(key: keyof Deployment['contracts'], path: string, name: string, args: unknown[]) {
  if (d.contracts[key]) return d.contracts[key];
  const { abi, bytecode } = artifact(path, name);
  const gasPrice = await pub.getGasPrice();
  const data = encodeDeployData({ abi, bytecode: bytecode.object, args });
  const gas = withMargin(await pub.estimateGas({ account: owner.address, data }));
  const hash = await wallet(owner).sendTransaction({ data, gas, gasPrice, type: 'legacy' });
  const r = await mined(hash, `deploy ${name}`);
  d.contracts[key] = r.contractAddress as Hex;
  save();
  console.log(`  ${name} at ${r.contractAddress}`);
  return d.contracts[key];
}

async function send(from: Account, label: string, tx: { to: Hex; abi: Abi; functionName: string; args: unknown[] }) {
  const gasPrice = await pub.getGasPrice();
  const gas = withMargin(await pub.estimateContractGas({ ...tx, address: tx.to, account: from.address } as never));
  const hash = await wallet(from).writeContract({ ...tx, address: tx.to, gas, gasPrice, type: 'legacy' } as never);
  return mined(hash, label);
}

/** Hedera's own account number for an EVM address (it exists once HBAR has been sent to the address). */
async function accountId(address: Hex): Promise<string | undefined> {
  for (let i = 0; i < 10; i++) {
    const r = await fetch(`${MIRROR}/accounts/${address}`);
    if (r.ok) return ((await r.json()) as { account: string }).account;
    await new Promise((s) => setTimeout(s, 2_000));
  }
  return undefined;
}

console.log(`owner ${owner.address}: ${formatEther(await pub.getBalance({ address: owner.address }))} HBAR`);
d.owner = { address: owner.address, accountId: (await accountId(owner.address)) ?? '' };

console.log('1. contracts');
const usd = await deploy('testUsd', 'TestUSD.sol', 'TestUSD', []);
const book = await deploy('oddsBook', 'OddsBook.sol', 'OddsBook', [usd, owner.address, owner.address, FEE_BPS, MAX_POT, 0n]);
const source = await deploy('chainlinkAtTimeSource', 'ChainlinkAtTimeSource.sol', 'ChainlinkAtTimeSource', [
  book,
  Object.values(FEEDS),
  GRACE,
  MAX_AGE,
]);
const bookAbi = artifact('OddsBook.sol', 'OddsBook').abi;
const usdAbi = artifact('TestUSD.sol', 'TestUSD').abi;
if (!d.txs['allow source']) {
  await send(owner, 'allow source', { to: book!, abi: bookAbi, functionName: 'setSource', args: [source, true] });
}

console.log('2. agents');
for (const [name, index] of Object.entries(KEY_INDEX) as [keyof typeof KEY_INDEX, number][]) {
  const a = agent(index);
  const entry = (d.agents[name] ??= { address: a.address, index });
  if (entry.ready) continue;
  if ((await pub.getBalance({ address: a.address })) < AGENT_HBAR / 2n) {
    // The first HBAR sent to a new address also creates its Hedera account, which costs extra gas.
    const gasPrice = await pub.getGasPrice();
    const hash = await wallet(owner).sendTransaction({ to: a.address, value: AGENT_HBAR, gas: 800_000n, gasPrice, type: 'legacy' });
    await mined(hash, `fund ${name}`);
  }
  entry.accountId = await accountId(a.address);
  if ((await pub.readContract({ address: usd!, abi: erc20Abi, functionName: 'balanceOf', args: [a.address] })) < AGENT_USD) {
    await send(owner, `mint ${name}`, { to: usd!, abi: usdAbi, functionName: 'mint', args: [a.address, AGENT_USD] });
  }
  await send(a, `approve ${name}`, { to: usd!, abi: erc20Abi, functionName: 'approve', args: [book, maxUint256] });
  entry.ready = true;
  save();
  console.log(`  ${name}: ${a.address} (${entry.accountId})`);
}

console.log('3. topic');
if (!d.decisionTopic) {
  const ownerKey = PrivateKey.fromStringECDSA(pk.replace(/^0x/, ''));
  const agentKeys = Object.values(KEY_INDEX).map((index) => PrivateKey.fromBytesECDSA(agent(index).getHdKey().privateKey!).publicKey);
  const client = Client.forTestnet().setOperator(d.owner.accountId, ownerKey);
  // Any one of the three keys may write. Each writer pays from its own account, so the network's own
  // record of who paid is the proof of who wrote a message.
  const tx = await new TopicCreateTransaction()
    .setTopicMemo('Odds Network on Hedera: agent quotes, decisions and outcomes')
    .setSubmitKey(new KeyList([ownerKey.publicKey, ...agentKeys], 1))
    .execute(client);
  d.decisionTopic = (await tx.getReceipt(client)).topicId!.toString();
  client.close();
  save();
}
console.log(`  ${d.decisionTopic}: ${d.explorer}/topic/${d.decisionTopic}`);

console.log('4. fees');
for (const [name, index] of Object.entries(KEY_INDEX) as [keyof typeof KEY_INDEX, number][]) {
  const a = agent(index);
  const balance = await pub.getBalance({ address: a.address });
  if (balance >= TOP_UP_BELOW) {
    console.log(`  ${name}: ${formatEther(balance)} HBAR`);
    continue;
  }
  const gasPrice = await pub.getGasPrice();
  const gas = withMargin(await pub.estimateGas({ account: owner.address, to: a.address, value: TOP_UP }));
  const hash = await wallet(owner).sendTransaction({ to: a.address, value: TOP_UP, gas, gasPrice, type: 'legacy' });
  await mined(hash, `top up ${name}`);
}
save();
console.log(`done: ${FILE}`);
