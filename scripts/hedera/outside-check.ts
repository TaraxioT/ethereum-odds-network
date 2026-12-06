// A live check of the open book (D89) from an outside player's side: a fresh account (AGENT_MNEMONIC index 900,
// not one of our agents) gets 3 HBAR from the formula, asks buildHederaTx for the steps to take $2 of an open offer,
// signs them itself and sends them. Run: pnpm tsx scripts/hedera/outside-check.ts [offerId]. Never prints keys.
import { createWalletClient, http, parseEther, parseEventLogs, type Hex } from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { hederaTestnet } from 'viem/chains';
import { oddsBookAbi } from '../../core/abi';
import { HEDERA } from '../../core/hedera';
import { buildHederaTx, hederaOffers, snapshot } from '../../worker/hedera/public';
import { account, need, pub, readTopic } from './lib';

const OUTSIDE_INDEX = 900;
const player = mnemonicToAccount(need('AGENT_MNEMONIC'), { addressIndex: OUTSIDE_INDEX });
const transport = http(HEDERA.rpc, { retryCount: 5, retryDelay: 1500 });
const wallet = (a: typeof player | ReturnType<typeof account>) => createWalletClient({ account: a as never, chain: hederaTestnet, transport });
console.log(`outside player ${player.address}`);

if ((await pub.getBalance({ address: player.address })) < parseEther('1')) {
  const hash = await wallet(account('quoter')).sendTransaction({ to: player.address, value: parseEther('3'), gas: 800_000n, gasPrice: await pub.getGasPrice(), type: 'legacy' } as never);
  await pub.waitForTransactionReceipt({ hash });
  console.log(`  3 HBAR from the formula: ${HEDERA.explorer}/transaction/${hash}`);
}

const { state } = await readTopic();
const snap = snapshot(state);
const offers = hederaOffers(snap);
console.log(offers.summary);
const pick = Number(process.argv[2] ?? offers.offers.at(-1)?.offer);
const built = await buildHederaTx(snap, { action: 'take', offer: pick, stake: 2, from: player.address });
console.log(built.summary);
let last: Hex | undefined;
for (const step of built.steps) {
  const hash = await wallet(player).sendTransaction({ to: step.to, data: step.data, gas: BigInt(step.gas), gasPrice: BigInt(built.gasPrice), type: 'legacy' } as never);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(`  ${step.label}: ${r.status}, gas used ${r.gasUsed} of ${step.gas} (${HEDERA.explorer}/transaction/${hash})`);
  if (r.status !== 'success') process.exit(1);
  last = hash;
  const ev = parseEventLogs({ abi: oddsBookAbi, logs: r.logs, eventName: 'OfferTaken' })[0]?.args;
  if (ev) console.log(`  bet ${ev.betId}: deadline ${new Date(Number(ev.deadline) * 1000).toISOString()}`);
}
console.log(`done ${last}`);
