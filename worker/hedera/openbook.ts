// The formula's two jobs for the open book (D89) and scheduled settlement (D90), one call each per turn:
//   recordOutsideTakes: a take on one of our agents' offers by an account that isn't ours (an outside agent or a
//     person on /hedera) never reaches the topic by itself, so the formula reads OfferTaken events from the
//     contract and writes a `taken` message naming the outside player. The bet then replays, settles and pays
//     like any other.
//   armBets: every live bet of $1 or more gets its settle call scheduled on Hedera (HIP-1215) through
//     ScheduledSettler, and a `scheduled` message goes to the topic. settleDue then leaves it to Hedera unless
//     the call is two minutes late.
import { createWalletClient, http, parseEventLogs, type Hex } from 'viem';
import { hederaTestnet } from 'viem/chains';
import { oddsBookAbi } from '../../core/abi';
import { scheduledSettlerAbi } from '../../core/hedera-abi';
import { HEDERA, claimText, moneyLine, type HederaState } from '../../core/hedera';
import { hbarBalance, now, pub, say, short, type Actor } from './chain';

/** The least pot (both stakes) worth a schedule, in test-dollar base units: $1 (the contract checks it too). */
export const MIN_SCHEDULED_POT = 1_000_000;
/** Leave a bet to the formula when its deadline is closer than this: the arm itself takes a few seconds. */
const ARM_BEFORE = 20;
/**
 * An arm used 1,486,025 gas on testnet (6 December 2026): Hedera charges the schedule's creation fee to the caller as
 * gas, about 2.5 HBAR, from the formula's own fuel. The settler's HBAR pays only the scheduled call when it runs.
 * The relay estimated it fine; this limit is used only if it can't.
 */
const ARM_GAS = 1_800_000n;
/** The formula arms bets only while it has at least this much HBAR, so arming never eats the fuel it bets with. */
export const ARM_FUEL_HBAR = 30;
/** The settler pays each scheduled call's gas (200k gas, about 0.35 HBAR) when it runs; below this it arms nothing. */
export const SETTLER_FLOOR_HBAR = 3;
/** At most this many blocks (about 2 s each) are read for takes in one turn. */
const MAX_BLOCKS = 900n;

const ours = new Set([HEDERA.agents.quoter.address, HEDERA.agents.aiAgent.address].map((a) => a.toLowerCase()));

/** What the formula remembers for these jobs (kept in QuoterMemory). */
export interface OpenBookMemory {
  /** The last block read for takes. */
  takesBlock?: string;
  /** Bets it armed (or tried to: a bet that can't be armed isn't tried again). */
  armed?: number[];
}

/** The bets an armer should schedule: live, $1 or more, not yet scheduled, deadline far enough ahead. */
export function betsToArm(state: HederaState, tried: readonly number[], t = now()): number[] {
  const out: number[] = [];
  for (const b of state.bets.values()) {
    if (b.outcome || b.settlesAt !== undefined || tried.includes(b.bet)) continue;
    if (b.offererStake + b.takerStake < MIN_SCHEDULED_POT || b.deadline <= t + ARM_BEFORE) continue;
    out.push(b.bet);
  }
  return out.sort((x, y) => x - y);
}

export async function armBets(a: Actor, state: HederaState, mem: OpenBookMemory): Promise<void> {
  if (!HEDERA.settler) return;
  const settler = HEDERA.settler as Hex;
  const tried = (mem.armed ??= []);
  const due = betsToArm(state, tried);
  if (!due.length) return;
  const left = await hbarBalance(settler);
  if (left < SETTLER_FLOOR_HBAR) {
    a.log(`the settler has ${left.toFixed(1)} HBAR left, too little to schedule; the formula settles bets itself until it is topped up (pnpm hedera:settler --fund 50)`);
    mem.armed = [...tried, ...due].slice(-200); // these few stay with the formula; said once, not every turn
    return;
  }
  for (const bet of due.slice(0, Math.floor(left / 0.5))) {
    tried.push(bet);
    try {
      const [at0] = await pub.readContract({ address: settler, abi: scheduledSettlerAbi, functionName: 'armed', args: [BigInt(bet)] });
      if (at0 !== 0n) continue; // armed already (by an earlier turn whose message didn't land)
      let gas = ARM_GAS;
      try {
        gas = ((await pub.estimateContractGas({ address: settler, abi: scheduledSettlerAbi, functionName: 'arm', args: [BigInt(bet)], account: a.account.address })) * 120n) / 100n;
      } catch {
        // the relay may not simulate the schedule service; the fixed limit covers it
      }
      const wallet = createWalletClient({ account: a.account, chain: hederaTestnet, transport: http(HEDERA.rpc) });
      const hash = await wallet.writeContract({ address: settler, abi: scheduledSettlerAbi, functionName: 'arm', args: [BigInt(bet)], gas, gasPrice: await pub.getGasPrice(), type: 'legacy' });
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 90_000, pollingInterval: 2_000 });
      if (r.status !== 'success') throw new Error(`the settler rejected arm (transaction ${hash.slice(0, 12)}…)`);
      const ev = parseEventLogs({ abi: scheduledSettlerAbi, logs: r.logs, eventName: 'BetArmed' })[0]?.args;
      if (!ev) throw new Error('arm went through but logged no BetArmed');
      await say(a, { t: 'scheduled', bet, at: Number(ev.at), schedule: ev.schedule, tx: hash });
      a.log(`bet ${bet} will settle itself at ${new Date(Number(ev.at) * 1000).toISOString().slice(11, 19)} UTC: Hedera runs the call, no server needed`);
    } catch (e) {
      a.log(`bet ${bet} could not be scheduled, so the formula will settle it: ${short(e)}`);
    }
  }
  mem.armed = tried.slice(-200);
}

export async function recordOutsideTakes(a: Actor, state: HederaState, mem: OpenBookMemory): Promise<void> {
  const latest = await pub.getBlockNumber();
  const from = mem.takesBlock ? BigInt(mem.takesBlock) + 1n : latest - 300n;
  const start = latest - from > MAX_BLOCKS ? latest - MAX_BLOCKS : from;
  if (start > latest) return;
  const logs = await pub.getLogs({
    address: HEDERA.oddsBook,
    event: oddsBookAbi.find((x) => x.type === 'event' && x.name === 'OfferTaken') as never,
    fromBlock: start,
    toBlock: latest,
  });
  for (const ev of parseEventLogs({ abi: oddsBookAbi, logs, eventName: 'OfferTaken' })) {
    const { offerId, betId, taker, offererStake, takerStake } = ev.args;
    const offer = state.offers.get(Number(offerId));
    if (ours.has(taker.toLowerCase()) || !offer || state.bets.has(Number(betId))) continue;
    await say(a, { t: 'taken', offer: Number(offerId), bet: Number(betId), stake: Number(takerStake), matched: Number(offererStake), tx: ev.transactionHash, taker });
    a.log(`an outside player (${taker}) took offer ${offerId} (${claimText(offer)}): ${moneyLine(takerStake, offererStake)}, bet ${betId}`);
  }
  mem.takesBlock = latest.toString();
}
