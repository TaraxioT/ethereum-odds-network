// The quoter: the formula agent on Hedera testnet. Run: pnpm hedera:quoter
// It uses no AI model. Every 20 seconds it:
//   1. settles bets whose deadline has passed (the contract reads Chainlink itself);
//   2. takes the AI agent's offers when the formula says the price is good enough;
//   3. keeps one offer open per asset (HBAR, BTC, ETH), priced by the formula plus a margin, and
//      replaces an offer when a new Chainlink price has turned it into a losing one;
//   4. gets back the stake of offers nobody took.
// Everything it does is written to the HCS topic from its own Hedera account.
import { parseEventLogs } from 'viem';
import { offerStakes, offererEdge, takerEdge } from '../../worker/agents/pricing';
import { oddsBookAbi } from '../../core/abi';
import { ASSETS, HEDERA, Kind, claimText, encodeChainlinkAtTime, hashscanTopic, level18, levelUsd, moneyLine, type Asset, type KindName } from '../../core/hedera';
import { ZERO, book, checkFuel, formulaChance, getOffer, history, log, now, publish, readTopic, send, settleDue, short, sleep } from './lib';

const TICK = Number(process.env.HEDERA_QUOTER_TICK ?? 20) * 1000;
/** How far ahead an offer's deadline is, and how long before the deadline it stops being takeable. */
const HORIZON = 8 * 60;
const CLOSE_BEFORE = 150;
/** The formula's profit target on its own offers, and the least it wants from someone else's, per $1 of pot. */
const MARGIN = 0.03;
const TAKE_EDGE = 0.02;
/** When the price has moved so far that an open offer of its own would lose this much per $1 of pot, it replaces the offer. */
const REQUOTE_BELOW = -0.05;
/** At most one new offer every this many seconds, so fees stay low. */
const GAP = 45;
const POTS = [4_000_000n, 5_000_000n, 6_000_000n, 8_000_000n];
const OFFSETS = [-0.0025, -0.001, 0, 0.001, 0.0025];

const pick = <T>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)]!;
const shuffled = <T>(xs: readonly T[]) => [...xs].sort(() => Math.random() - 0.5);

const handled = new Set<number>(); // offers of the AI agent already looked at
const closedHere = new Set<number>();
let lastPost = 0;

async function takeAiOffers(state: Awaited<ReturnType<typeof readTopic>>['state']) {
  for (const o of state.offers.values()) {
    if (o.by !== 'aiAgent' || o.closed || o.left <= 0 || o.expires <= now() + 25 || handled.has(o.offer)) continue;
    handled.add(o.offer);
    const on = await getOffer(o.offer);
    if (!on.open) continue;
    const p = formulaChance(o.asset, o.kind, o.line, o.deadline, await history(o.asset));
    const edge = takerEdge(p, on.offererRemaining, on.takerRemaining);
    const what = `the AI agent's offer ${o.offer} (${claimText(o)})`;
    if (edge < TAKE_EDGE) {
      log(`leaves ${what}: the formula expects ${edge >= 0 ? 'too little' : 'a loss'} at that price`);
      continue;
    }
    const r = await send('quoter', { ...book, functionName: 'take', args: [BigInt(o.offer), on.takerRemaining] });
    const ev = parseEventLogs({ abi: oddsBookAbi, logs: r.logs, eventName: 'OfferTaken' })[0]!.args;
    await publish('quoter', {
      t: 'taken',
      offer: o.offer,
      bet: Number(ev.betId),
      stake: Number(ev.takerStake),
      matched: Number(ev.offererStake),
      tx: r.transactionHash,
    });
    log(`takes ${what}: ${moneyLine(ev.takerStake, ev.offererStake)} (bet ${ev.betId})`);
  }
}

function price(asset: Asset, hist: Awaited<ReturnType<typeof history>>, deadline: number) {
  const spot = hist.at(-1)!.price;
  for (const off of shuffled(OFFSETS)) {
    const kind: KindName = pick(['above', 'below']);
    const line = levelUsd(level18(asset, spot * (1 + off)));
    const stakes = offerStakes(formulaChance(asset, kind, line, deadline, hist), MARGIN, pick(POTS));
    if (stakes) return { kind, line, ...stakes };
  }
  return null;
}

async function keepOffers(state: Awaited<ReturnType<typeof readTopic>>['state']) {
  for (const asset of shuffled(ASSETS)) {
    const t = now();
    const mine = [...state.offers.values()].filter((o) => o.by === 'quoter' && o.asset === asset && !o.closed && !closedHere.has(o.offer));
    const hist = await history(asset);
    // An offer that is still open: keep it unless a new Chainlink price has made it a losing one.
    const open = mine.find((o) => o.left > 0 && o.expires > t + 30);
    let moved: typeof open;
    if (open) {
      const edge = offererEdge(formulaChance(asset, open.kind, open.line, open.deadline, hist), BigInt(Math.floor((open.stake * open.left) / open.want)), BigInt(open.left));
      if (edge >= REQUOTE_BELOW) continue;
      moved = open;
    } else if (t - lastPost < GAP) continue;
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
      closedHere.add(stale.offer);
      stale = undefined;
    }
    const r = stale
      ? await send('quoter', { ...book, functionName: 'replaceOffer', args: [BigInt(stale.offer), input] })
      : await send('quoter', { ...book, functionName: 'postOffer', args: [input] });
    if (stale) closedHere.add(stale.offer);
    lastPost = now();
    const offer = Number(parseEventLogs({ abi: oddsBookAbi, logs: r.logs, eventName: 'OfferPosted' })[0]!.args.offerId);
    await publish('quoter', {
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
    log(
      `offer ${offer}${moved ? ` (replaces offer ${moved.offer}: the price moved)` : ''}: ${claimText({ asset, kind: q.kind, line: q.line, deadline })}. To take the other side: ${moneyLine(q.takerStake, q.offererStake)}`,
    );
  }
}

/** Offers whose time ran out with stake still in them: send the stake back to whoever offered. */
async function closeExpired(state: Awaited<ReturnType<typeof readTopic>>['state']) {
  for (const o of state.offers.values()) {
    // The quoter's own stale offers are replaced by its next offer on the same asset; after ten minutes it gives up waiting.
    const due = o.by === 'aiAgent' ? o.expires < now() - 5 : o.expires < now() - 600;
    if (o.closed || closedHere.has(o.offer) || o.left <= 0 || !due) continue;
    closedHere.add(o.offer);
    if (!(await getOffer(o.offer)).open) continue;
    const r = await send('quoter', { ...book, functionName: 'expireOffer', args: [BigInt(o.offer)] });
    await publish('quoter', { t: 'closed', offer: o.offer, tx: r.transactionHash });
    log(`offer ${o.offer} ran out untaken; its stake went back`);
  }
}

log(`quoter running. Log: ${hashscanTopic()}`);
for (let i = 0; ; i++) {
  try {
    if (i % 30 === 0) await checkFuel('quoter');
    const { state } = await readTopic();
    await settleDue('quoter', state);
    await takeAiOffers(state);
    await keepOffers(state);
    await closeExpired(state);
  } catch (e) {
    log(`! ${short(e)}`);
  }
  await sleep(TICK);
}
