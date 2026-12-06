// ScheduledSettler on Hedera testnet (D90): deploy it, fund it, and optionally arm one bet by hand.
//   pnpm hedera:settler                  deploy (once) and fund it up to SETTLER_HBAR (default 50 HBAR)
//   pnpm hedera:settler --fund 30        send 30 more HBAR to it
//   pnpm hedera:settler --arm 123        schedule the settle call for live bet 123 (a live check of HIP-1215)
// The deployer, owner and armer is the formula's account (AGENT_MNEMONIC index 0), because the server arms bets
// with that same key (HEDERA_QUOTER_KEY). The formula's own fuel is never taken below KEEP_HBAR.
// Env (from .env): AGENT_MNEMONIC. Never prints keys. Records the address in deployments/hedera-testnet.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { encodeDeployData, formatEther, parseEther, parseEventLogs, type Abi, type Hash, type Hex } from 'viem';
import { createWalletClient, http } from 'viem';
import { hederaTestnet } from 'viem/chains';
import { scheduledSettlerAbi } from '../../core/hedera-abi';
import { HEDERA } from '../../core/hedera';
import { account, pub } from './lib';

const FILE = 'deployments/hedera-testnet.json';
/** Settle used about 118k gas on Hedera testnet; Hedera bills at least 80% of the limit, so 200k and no more. */
const SETTLE_GAS = 200_000n;
const KEEP_HBAR = 60;
/** An arm used about 1.49M gas (the schedule fee is charged to the caller as gas); used only if the relay can't estimate. */
const ARM_GAS = 1_800_000n;

const d = JSON.parse(readFileSync(FILE, 'utf8')) as { contracts: Record<string, Hex>; txs: Record<string, Hash> };
const save = () => writeFileSync(FILE, `${JSON.stringify(d, null, 2)}\n`);
const quoter = account('quoter');
const wallet = createWalletClient({ account: quoter, chain: hederaTestnet, transport: http(HEDERA.rpc, { retryCount: 5, retryDelay: 1500 }) });
const arg = (flag: string) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function mined(hash: Hash, label: string) {
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 120_000, pollingInterval: 2_000 });
  if (r.status !== 'success') throw new Error(`${label} failed: ${HEDERA.explorer}/transaction/${hash}`);
  console.log(`  ${label}: ${HEDERA.explorer}/transaction/${hash}`);
  return r;
}

const hbarOf = async (a: Hex) => Number(formatEther(await pub.getBalance({ address: a })));

console.log(`formula ${quoter.address}: ${(await hbarOf(quoter.address)).toFixed(2)} HBAR`);

// 1. deploy
let settler = d.contracts.scheduledSettler;
if (!settler) {
  const art = JSON.parse(readFileSync('contracts/out/ScheduledSettler.sol/ScheduledSettler.json', 'utf8')) as { abi: Abi; bytecode: { object: Hex } };
  const data = encodeDeployData({ abi: art.abi, bytecode: art.bytecode.object, args: [HEDERA.oddsBook, quoter.address, SETTLE_GAS] });
  const gas = ((await pub.estimateGas({ account: quoter.address, data })) * 115n) / 100n;
  const hash = await wallet.sendTransaction({ data, gas, gasPrice: await pub.getGasPrice(), type: 'legacy' });
  const r = await mined(hash, 'deploy ScheduledSettler');
  settler = r.contractAddress as Hex;
  d.contracts.scheduledSettler = settler;
  d.txs['deploy ScheduledSettler'] = hash;
  save();
}
console.log(`ScheduledSettler ${settler}: ${HEDERA.explorer}/contract/${settler}`);

// 2. fund
const balance = await hbarOf(settler);
const target = Number(process.env.SETTLER_HBAR ?? 50);
// Fund only on the first run or when asked: 50 HBAR pays for about 140 scheduled calls.
const extra = arg('--fund');
const want = extra ? Number(extra) : Math.max(0, target - balance);
if (want > 0) {
  const left = (await hbarOf(quoter.address)) - want;
  if (left < KEEP_HBAR) throw new Error(`sending ${want} HBAR would leave the formula ${left.toFixed(1)} HBAR (keep at least ${KEEP_HBAR}); top it up first`);
  const value = parseEther(String(want));
  const gas = ((await pub.estimateGas({ account: quoter.address, to: settler, value })) * 115n) / 100n;
  const hash = await wallet.sendTransaction({ to: settler, value, gas, gasPrice: await pub.getGasPrice(), type: 'legacy' });
  await mined(hash, `fund ScheduledSettler ${want} HBAR`);
  d.txs[`fund ScheduledSettler ${new Date().toISOString().slice(0, 16)}`] = hash;
  save();
}
console.log(`  holds ${(await hbarOf(settler)).toFixed(2)} HBAR (it pays each scheduled call's gas, about 0.35 HBAR; the arm itself costs the formula about 2.5 HBAR)`);

// 3. arm one bet by hand
const bet = arg('--arm');
if (bet) {
  const args = [BigInt(bet)] as const;
  let gas = ARM_GAS;
  try {
    gas = ((await pub.estimateContractGas({ address: settler, abi: scheduledSettlerAbi, functionName: 'arm', args, account: quoter.address })) * 120n) / 100n;
  } catch (e) {
    console.log(`  the relay could not estimate arm (${(e as Error).message.split('\n')[0]}); using ${ARM_GAS} gas`);
  }
  const hash = await wallet.writeContract({ address: settler, abi: scheduledSettlerAbi, functionName: 'arm', args, gas, gasPrice: await pub.getGasPrice(), type: 'legacy' });
  const r = await mined(hash, `arm bet ${bet}`);
  const ev = parseEventLogs({ abi: scheduledSettlerAbi, logs: r.logs, eventName: 'BetArmed' })[0]?.args;
  if (ev) console.log(`  bet ${bet} settles itself at ${new Date(Number(ev.at) * 1000).toISOString()} (schedule ${ev.schedule}, gas used ${r.gasUsed})`);
}
