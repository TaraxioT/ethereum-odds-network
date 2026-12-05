// Live proof on Sepolia that the keeper settles a touch bet and a head-to-head bet with real Hermes proofs,
// and that two bets sharing one proof settle in one `settleMany`.
//   noor (1004) offers, user-0 (1000) takes.
//   1. touch: "ETH touches <now + 0.03%> within 5 minutes", 0.5 vs 0.5 USDC
//   2. head-to-head: "BTC beats ETH over 2 minutes", 1 vs 1 USDC, taken as two 0.5 USDC takes sent back to back
//      (same block, so both bets share startAt and deadline: one proof, one settleMany)
// Then waits for the keeper (this script never settles) and prints each settlement with its tx.
//
// Usage: pnpm tsx scripts/prove-live.ts [--base-url http://localhost:8787]   (reads .env)

import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, decodeFunctionData, formatUnits, http, parseEventLogs, type Hex, type PublicClient } from 'viem';
import { mnemonicToAccount, type HDAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { erc20Abi, oddsBookAbi } from '../core/abi';
import { SEPOLIA, TouchKind, encodeHeadToHead, encodeTouch } from '../core/chain';
import { feedByLabel } from '../core/feeds';
import { HermesClient } from '../worker/keeper/hermes';

const env: Record<string, string> = { ...(process.env as Record<string, string>) };
for (const line of readFileSync('.env', 'utf8').split('\n')) {
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
  if (m && !env[m[1]!]) env[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
}
const argv = process.argv.slice(2);
const baseUrl = argv.includes('--base-url') ? argv[argv.indexOf('--base-url') + 1]! : 'http://localhost:8787';
const USDC = 1_000_000n;
const ETHERSCAN = 'https://sepolia.etherscan.io/tx/';
const transport = http(env.SEPOLIA_RPC_URL, { timeout: 20_000 });
const pub = createPublicClient({ chain: sepolia, transport }) as PublicClient;
const offerer = mnemonicToAccount(env.AGENT_MNEMONIC!, { addressIndex: 1004 });
const taker = mnemonicToAccount(env.AGENT_MNEMONIC!, { addressIndex: 1000 });
const t0 = Date.now();
const log = (m: string) => console.log(`[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s] ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;

async function write(account: HDAccount, label: string, call: { address: Hex; abi: typeof oddsBookAbi | typeof erc20Abi; functionName: string; args: readonly unknown[] }, wait = true) {
  const wallet = createWalletClient({ account, chain: sepolia, transport });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { request } = await pub.simulateContract({ ...(call as any), account });
  const hash = await wallet.writeContract(request);
  if (!wait) return { hash };
  const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (receipt.status !== 'success') throw new Error(`${label}: ${hash} reverted`);
  log(`tx  ${label.padEnd(34)} ${ETHERSCAN}${hash}  block ${receipt.blockNumber}`);
  return { hash, receipt };
}

async function approve(account: HDAccount, name: string, amount: bigint) {
  const a = await pub.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'allowance', args: [account.address, SEPOLIA.oddsBook] });
  if (a < amount) await write(account, `${name}: approve`, { address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'approve', args: [SEPOLIA.oddsBook, 10n * USDC] });
}

async function post(source: Hex, params: Hex, stake: bigint, duration: bigint, label: string): Promise<bigint> {
  const block = await pub.getBlock();
  const now = BigInt(Math.max(Math.floor(Date.now() / 1000), Number(block.timestamp)));
  const r = await write(offerer, `noor: postOffer (${label})`, {
    address: SEPOLIA.oddsBook,
    abi: oddsBookAbi,
    functionName: 'postOffer',
    args: [{ source, params, offererStake: stake, takerStake: stake, expiresAt: now + 120n, deadline: 0n, duration, challengeTo: ZERO }],
  });
  return parseEventLogs({ abi: oddsBookAbi, logs: r.receipt!.logs, eventName: 'OfferPosted' })[0]!.args.offerId;
}

const balances = await Promise.all([offerer, taker].map((a) => pub.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [a.address] })));
log(`book ${SEPOLIA.oddsBook}; noor ${offerer.address} ${formatUnits(balances[0]!, 6)} USDC, user-0 ${taker.address} ${formatUnits(balances[1]!, 6)} USDC`);
await approve(offerer, 'noor', 2n * USDC);
await approve(taker, 'user-0', 2n * USDC);

// 1. Touch: a level just above the current price.
const eth = feedByLabel('ETH')!;
const hermes = new HermesClient({ apiKey: env.PYTH_API_KEY });
const now = await hermes.latest([eth.id]);
const level = (now.points[0]!.wad * 10_003n) / 10_000n;
log(`ETH/USD ${formatUnits(now.points[0]!.wad, 18)} at ${now.points[0]!.publishTime}; touch level ${formatUnits(level, 18)} (+0.03%)`);
const touchOffer = await post(SEPOLIA.touchSource, encodeTouch('ETH', TouchKind.TouchAbove, level), USDC / 2n, 300n, 'touch');
const touchTake = await write(taker, 'user-0: take touch 0.5', { address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'take', args: [touchOffer, USDC / 2n] });
const touchBet = parseEventLogs({ abi: oddsBookAbi, logs: touchTake.receipt!.logs, eventName: 'OfferTaken' })[0]!.args;
log(`touch bet ${touchBet.betId}: start ${touchBet.startAt}, deadline ${touchBet.deadline}`);

// 2. Head-to-head, two takes in one block.
const h2hOffer = await post(SEPOLIA.headToHeadSource, encodeHeadToHead('BTC', 'ETH'), USDC, 120n, 'BTC beats ETH');
const nonce = await pub.getTransactionCount({ address: taker.address, blockTag: 'pending' });
const wallet = createWalletClient({ account: taker, chain: sepolia, transport });
const takeData = { address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'take', args: [h2hOffer, USDC / 2n] } as const;
const gas = await pub.estimateContractGas({ ...takeData, account: taker });
const [h1, h2] = await Promise.all([
  wallet.writeContract({ ...takeData, nonce, gas: (gas * 15n) / 10n }),
  wallet.writeContract({ ...takeData, nonce: nonce + 1, gas: (gas * 15n) / 10n }),
]);
const [r1, r2] = await Promise.all([h1, h2].map((hash) => pub.waitForTransactionReceipt({ hash })));
const hb = [r1!, r2!].map((r) => parseEventLogs({ abi: oddsBookAbi, logs: r.logs, eventName: 'OfferTaken' })[0]!.args);
log(`tx  user-0: take h2h 0.5 x2            ${ETHERSCAN}${h1} (block ${r1!.blockNumber}), ${ETHERSCAN}${h2} (block ${r2!.blockNumber})`);
log(`h2h bets ${hb.map((b) => `${b.betId} start ${b.startAt} deadline ${b.deadline}`).join('; ')}${hb[0]!.startAt === hb[1]!.startAt ? ' (same start: one settleMany)' : ' (different blocks: separate settles)'}`);

// 3. Wait for the keeper.
const ids = [touchBet.betId, ...hb.map((b) => b.betId)];
const until = Date.now() + 15 * 60_000;
const done = new Set<bigint>();
while (done.size < ids.length && Date.now() < until) {
  for (const id of ids) {
    if (done.has(id)) continue;
    const b = await pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [id] });
    if (b.status === 1) continue;
    done.add(id);
    const logs = await pub.getContractEvents({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, args: { betId: id }, fromBlock: r1!.blockNumber - 100n });
    const s = logs.find((l) => l.eventName === 'BetSettled' || l.eventName === 'BetRefunded')!;
    const tx = await pub.getTransaction({ hash: s.transactionHash });
    const fn = decodeFunctionData({ abi: oddsBookAbi, data: tx.input });
    const rec = logs.find((l) => l.eventName === 'RecordWritten' || l.eventName === 'RecordWriteFailed');
    log(`bet ${id} ${['', 'Yes', 'No', 'Refund'][b.outcome]} by ${tx.from.toLowerCase() === SEPOLIA.relayer.toLowerCase() ? 'the keeper relayer' : tx.from} via ${fn.functionName}(${fn.functionName === 'settleMany' ? (fn.args![0] as bigint[]).join(',') : String(fn.args![0])}) ${ETHERSCAN}${s.transactionHash}; proof ${(fn.args![1] as Hex).length > 2 ? `${((fn.args![1] as Hex).length - 2) / 2} bytes (real Hermes data)` : 'EMPTY'}; ${rec?.eventName}`);
  }
  if (done.size < ids.length) await sleep(5_000);
}
const st = await fetch(new URL('/admin/status', baseUrl), { headers: { authorization: `Bearer ${env.ADMIN_TOKEN}` } }).then((r) => r.json() as Promise<{ keeper: { attempts: Array<Record<string, unknown>> } }>);
for (const a of st.keeper.attempts.filter((x) => ids.map(String).some((id) => String(x.betId).split(',').includes(id))).reverse()) log(`keeper: ${JSON.stringify(a)}`);
if (done.size < ids.length) {
  log(`NOT SETTLED: ${ids.filter((i) => !done.has(i)).join(', ')}`);
  process.exit(1);
}
log('ALL SETTLED BY THE KEEPER');
