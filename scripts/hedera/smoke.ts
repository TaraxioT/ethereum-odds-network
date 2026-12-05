// One real bet on Hedera testnet, end to end, with no AI and no topic: the quoter posts an offer, the
// AI agent's key takes it, and after the deadline anyone settles it from Chainlink with an empty proof.
// Run: pnpm hedera:smoke   (about two minutes; prints HashScan links)
import { parseEventLogs } from 'viem';
import { oddsBookAbi } from '../../core/abi';
import { HEDERA, Kind, claimText, encodeChainlinkAtTime, hashscanTx, level18, levelUsd, moneyLine } from '../../core/hedera';
import { book, latestRound, log, now, priceInForce, pub, send, sleep, usdBalance } from './lib';

const asset = 'HBAR';
const spot = await latestRound(asset);
const line = levelUsd(level18(asset, spot.price * 0.999));
const t = now();
const expires = t + 45;
const deadline = t + 110;
const stake = 2_000_000n;
log(`Chainlink ${asset} $${spot.price} (published ${t - spot.at}s ago)`);
log(`quoter offers: ${claimText({ asset, kind: 'above', line, deadline })}. ${moneyLine(stake, stake)}`);

const before = { quoter: await usdBalance('quoter'), aiAgent: await usdBalance('aiAgent') };
const posted = await send('quoter', {
  ...book,
  functionName: 'postOffer',
  args: [
    {
      source: HEDERA.source,
      params: encodeChainlinkAtTime(asset, Kind.Above, level18(asset, line)),
      offererStake: stake,
      takerStake: stake,
      expiresAt: BigInt(expires),
      deadline: BigInt(deadline),
      duration: 0n,
      challengeTo: '0x0000000000000000000000000000000000000000',
    },
  ],
});
const offerId = parseEventLogs({ abi: oddsBookAbi, logs: posted.logs, eventName: 'OfferPosted' })[0]!.args.offerId;
log(`offer ${offerId} posted (gas ${posted.gasUsed}): ${hashscanTx(posted.transactionHash)}`);

const taken = await send('aiAgent', { ...book, functionName: 'take', args: [offerId, stake] });
const betId = parseEventLogs({ abi: oddsBookAbi, logs: taken.logs, eventName: 'OfferTaken' })[0]!.args.betId;
log(`bet ${betId} started (gas ${taken.gasUsed}): ${hashscanTx(taken.transactionHash)}`);

while (now() <= deadline + 6) await sleep(3000);
let settled;
for (let i = 0; ; i++) {
  try {
    settled = await send('quoter', { ...book, functionName: 'settle', args: [betId, '0x'] });
    break;
  } catch (e) {
    if (i === 5) throw e;
    log(`not settleable yet (${(e as Error).message.split('\n')[0]}); trying again`);
    await sleep(5000);
  }
}
const bet = await pub.readContract({ address: HEDERA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [betId] });
const outcome = ['pending', 'yes', 'no', 'refund'][bet.outcome];
log(`settled (gas ${settled.gasUsed}): ${outcome}; price in force at the deadline $${await priceInForce(asset, deadline)}`);
log(hashscanTx(settled.transactionHash));
const after = { quoter: await usdBalance('quoter'), aiAgent: await usdBalance('aiAgent') };
log(`quoter ${(after.quoter - before.quoter) / 1e6 >= 0 ? '+' : ''}${(after.quoter - before.quoter) / 1e6}, AI agent ${(after.aiAgent - before.aiAgent) / 1e6 >= 0 ? '+' : ''}${(after.aiAgent - before.aiAgent) / 1e6} test dollars`);
