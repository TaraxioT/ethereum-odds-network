// The quoter: the formula agent on Hedera testnet, one turn at a time inside the HederaDesk (plan 07).
// It uses no AI model. Each turn (about every 20 seconds) it:
//   1. settles bets whose deadline has passed (the contract reads Chainlink itself);
//   2. takes the AI agent's offers when the formula says the price is good enough;
//   3. keeps one offer open per asset (HBAR, BTC, ETH), priced by the formula plus a margin, and
//      replaces an offer when a new Chainlink price has turned it into a losing one;
//   4. gets back the stake of offers nobody took.
// Everything it does is written to the HCS topic from its own Hedera account.
import { parseEventLogs } from 'viem';
import { oddsBookAbi } from '../../core/abi';
import { ASSETS, HEDERA, Kind, claimText, encodeChainlinkAtTime, level18, levelUsd, moneyLine, type Asset, type HederaState, type KindName } from '../../core/hedera';
import { offerStakes, offererEdge, takerEdge } from '../agents/pricing';
import { ZERO, book, formulaChance, getOffer, history, now, say, send, settleDue, short, type Actor, type Round } from './chain';
import { ARM_FUEL_HBAR, armBets, recordOutsideTakes, type OpenBookMemory } from './openbook';

/** How far ahead an offer's deadline is, and how long before the deadline it stops being takeable. */
export const HORIZON = 20 * 60;
const CLOSE_BEFORE = 150;
/** The formula's profit target on its own offers, and the least it wants from someone else's, per $1 of pot. */
const MARGIN = 0.03;
const TAKE_EDGE = 0.02;
/** When the price has moved so far that an open offer of its own would lose this much per $1 of pot, it replaces the offer. */
const REQUOTE_BELOW = -0.05;
/** At most one new offer every this many seconds, and at most one price-move replacement per asset every REPLACE_GAP. */
const GAP = 45;
export const REPLACE_GAP = 10 * 60;
/** Below this many HBAR the formula stops posting offers (each costs about 0.5 HBAR) but keeps settling and taking. */
export const LOW_FUEL_HBAR = 10;
const POTS = [4_000_000n, 5_000_000n, 6_000_000n, 8_000_000n];
const OFFSETS = [-0.0025, -0.001, 0, 0.001, 0.0025];

const pick = <T>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)]!;
const shuffled = <T>(xs: readonly T[]) => [...xs].sort(() => Math.random() - 0.5);

/** What the quoter remembers between turns. The desk stores it, so a restart doesn't repeat work. */
export interface QuoterMemory extends OpenBookMemory {
  /** The AI agent's offers it has already looked at. */
  handled: number[];
  /** Offers it closed or replaced whose closing the mirror node may not show yet. */
  closed: number[];
  /** Bets it settled whose result the mirror node may not show yet. */
  settled: number[];
  lastPost: number;
  /** Per asset: when it last replaced an offer because the price moved. */
  lastReplace: Partial<Record<Asset, number>>;
}

export const emptyQuoterMemory = (): QuoterMemory => ({ handled: [], closed: [], settled: [], lastPost: 0, lastReplace: {} });

/** Keep the remembered lists short: anything older than the newest 200 is long settled on the topic. */
const trim = (xs: number[]) => xs.slice(-200);

async function takeAiOffers(a: Actor, state: HederaState, mem: QuoterMemory) {
  for (const o of state.offers.values()) {
    if (o.by !== 'aiAgent' || o.closed || o.left <= 0 || o.expires <= now() + 25 || mem.handled.includes(o.offer)) continue;
    mem.handled.push(o.offer);
    const on = await getOffer(o.offer);
    if (!on.open) continue;
    const p = formulaChance(o.asset, o.kind, o.line, o.deadline, await history(o.asset));
    const edge = takerEdge(p, on.offererRemaining, on.takerRemaining);
    const what = `the AI agent's offer ${o.offer} (${claimText(o)})`;
    if (edge < TAKE_EDGE) {
      a.log(`leaves ${what}: the formula expects ${edge >= 0 ? 'too little' : 'a loss'} at that price`);
      continue;
    }
    const r = await send(a, { ...book, functionName: 'take', args: [BigInt(o.offer), on.takerRemaining] });
    const ev = parseEventLogs({ abi: oddsBookAbi, logs: r.logs, eventName: 'OfferTaken' })[0]!.args;
    await say(a, { t: 'taken', offer: o.offer, bet: Number(ev.betId), stake: Number(ev.takerStake), matched: Number(ev.offererStake), tx: r.transactionHash });
    a.log(`takes ${what}: ${moneyLine(ev.takerStake, ev.offererStake)} (bet ${ev.betId})`);
  }
}

function price(asset: Asset, hist: Round[], deadline: number) {
  const spot = hist.at(-1)!.price;
  for (const off of shuffled(OFFSETS)) {
    const kind: KindName = pick(['above', 'below']);
    const line = levelUsd(level18(asset, spot * (1 + off)));
    const stakes = offerStakes(formulaChance(asset, kind, line, deadline, hist), MARGIN, pick(POTS));
    if (stakes) return { kind, line, ...stakes };
  }
  return null;
}

async function keepOffers(a: Actor, state: HederaState, mem: QuoterMemory) {
  for (const asset of shuffled(ASSETS)) {
    const t = now();
    const mine = [...state.offers.values()].filter((o) => o.by === 'quoter' && o.asset === asset && !o.closed && !mem.closed.includes(o.offer));
    const hist = await history(asset);
    // An offer that is still open: keep it unless a new Chainlink price has made it a losing one,
    // and even then replace it at most once every REPLACE_GAP (each replacement costs fuel).
    const open = mine.find((o) => o.left > 0 && o.expires > t + 30);
    let moved: typeof open;
    if (open) {
      const edge = offererEdge(formulaChance(asset, open.kind, open.line, open.deadline, hist), BigInt(Math.floor((open.stake * open.left) / open.want)), BigInt(open.left));
      if (edge >= REQUOTE_BELOW || t - (mem.lastReplace[asset] ?? 0) < REPLACE_GAP) continue;
      moved = open;
    } else if (t - mem.lastPost < GAP) continue;
    const deadline = Math.ceil((t + HORIZON) / 60) * 60;
    const expires = deadline - CLOSE_BEFORE;
    const q = price(asset, hist, deadline);
    if (!q) continue;
    const input = {
      source: HEDERA.source,
      params: encodeChainlinkAtTime(asset, q.kind === 'above' ? Kind.Above : Kind.Below, level18(asset, q.line)),
      offererStake: q.offererStake,
      takerStake: q.takerStake,
      expiresAt: BigInt(expires),
      deadline: BigInt(deadline),
      duration: 0n,
      challengeTo: ZERO,
    };
    // An old offer nobody took still holds its stake: replacing it gets that back in the same transaction.
    let stale = moved ?? mine.find((o) => o.left > 0 && o.expires <= t);
    if (stale && !(await getOffer(stale.offer)).open) {
      mem.closed.push(stale.offer);
      stale = undefined;
    }
    const r = stale
      ? await send(a, { ...book, functionName: 'replaceOffer', args: [BigInt(stale.offer), input] })
      : await send(a, { ...book, functionName: 'postOffer', args: [input] });
    if (stale) mem.closed.push(stale.offer);
    mem.lastPost = now();
    if (moved) mem.lastReplace[asset] = mem.lastPost;
    const offer = Number(parseEventLogs({ abi: oddsBookAbi, logs: r.logs, eventName: 'OfferPosted' })[0]!.args.offerId);
    await say(a, {
      t: 'quote',
      offer,
      asset,
      kind: q.kind,
      line: q.line,
      deadline,
      expires,
      stake: Number(q.offererStake),
      want: Number(q.takerStake),
      tx: r.transactionHash,
      ...(stale ? { replaces: stale.offer } : {}),
    });
    a.log(
      `offer ${offer}${moved ? ` (replaces offer ${moved.offer}: the price moved)` : ''}: ${claimText({ asset, kind: q.kind, line: q.line, deadline })}. To take the other side: ${moneyLine(q.takerStake, q.offererStake)}`,
    );
  }
}

/** Offers whose time ran out with stake still in them: send the stake back to whoever offered. */
async function closeExpired(a: Actor, state: HederaState, mem: QuoterMemory) {
  for (const o of state.offers.values()) {
    // The quoter's own stale offers are replaced by its next offer on the same asset; after ten minutes it gives up waiting.
    const due = o.by === 'aiAgent' ? o.expires < now() - 5 : o.expires < now() - 600;
    if (o.closed || mem.closed.includes(o.offer) || o.left <= 0 || !due) continue;
    mem.closed.push(o.offer);
    if (!(await getOffer(o.offer)).open) continue;
    const r = await send(a, { ...book, functionName: 'expireOffer', args: [BigInt(o.offer)] });
    await say(a, { t: 'closed', offer: o.offer, tx: r.transactionHash });
    a.log(`offer ${o.offer} ran out untaken; its stake went back`);
  }
}

/**
 * One turn of the formula. `hbar` is its latest fuel reading: below LOW_FUEL_HBAR it posts nothing new.
 * `mem` is changed in place; the caller saves it even when the turn throws part-way.
 */
export async function quoterTurn(a: Actor, state: HederaState, mem: QuoterMemory, hbar: number | null): Promise<void> {
  const settled = new Set(mem.settled);
  try {
    await settleDue(a, state, settled);
  } finally {
    mem.settled = trim([...settled]);
  }
  // The open book (D89) and scheduled settlement (D90): a failure here never stops the formula's own work.
  try {
    await recordOutsideTakes(a, state, mem);
  } catch (e) {
    a.log(`could not read takes from the contract: ${short(e)}`);
  }
  if (hbar === null || hbar >= ARM_FUEL_HBAR) await armBets(a, state, mem);
  try {
    await takeAiOffers(a, state, mem);
    if (hbar !== null && hbar < LOW_FUEL_HBAR) a.log(`low on fuel (${hbar.toFixed(1)} HBAR): no new offers until it is topped up`);
    else await keepOffers(a, state, mem);
    await closeExpired(a, state, mem);
  } finally {
    mem.handled = trim(mem.handled);
    mem.closed = trim(mem.closed);
  }
}
