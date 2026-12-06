// The live read model (DATA=live) against a fake chain and a fake Hermes:
// log decoding -> tables -> events, idempotency, ordering and catch-up,
// REST shapes, and profiles parsed from `odds-record`.

import { env } from 'cloudflare:workers';
import { runInDurableObject } from 'cloudflare:test';
import { encodeAbiParameters, encodeEventTopics, getAddress, keccak256, toHex, type Abi, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { cupsAbi, ensRecordHookAbi, oddsBookAbi, titlesAbi } from '../core/abi';
import { AtTimeKind, dnsEncode, encodeAtTime, encodeHeadToHead, encodeTouch, price18, SEPOLIA, TouchKind } from '../core/chain';
import type { EventEnvelope } from '../core/events';
import type { EventLog } from '../worker/durable/event-log';
import type { ChainReader } from '../worker/live/chain';
import { decodeLog, decodeParams, dnsDecode, parseOddsRecord, shortAddress, type RawLog } from '../worker/live/decode';
import { chainId } from '../worker/live/model';
import type { Fetcher } from '../worker/live/prices';

const OFFERER = getAddress('0xb2b6b4ba36abda4c1c0f4bdbe2b5f3c5ba14c30e');
const TAKER = getAddress('0x7a2cb4f1f2be2a19b0e3db9c6aaa3e2b4cc9d111');
const BETTOR = '0x1111111111111111111111111111111111111111' as Hex;
const RESOLVER = getAddress('0xf1ad7d5f95f7c5756b3ad750e1d47eba69154277');
const NAME = 'probe.oddsdesk.eth';
const T0 = 1_796_440_000;
const RECORD = 'v1 bets=1 won=1 lost=0 net=+0.98';

/** Build a raw log for `eventName` with ABI-correct topics and data. */
function mkLog(abi: Abi, address: Hex, eventName: string, args: Record<string, unknown>, block: number, tx: string, logIndex: number): RawLog {
  const ev = abi.find((x) => x.type === 'event' && x.name === eventName) as unknown as { inputs: Array<{ name: string; type: string; indexed?: boolean }> };
  const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain.map((i) => ({ type: i.type })), plain.map((i) => args[i.name]) as never);
  return { address, topics, data, blockNumber: BigInt(block), transactionHash: keccak256(toHex(tx)), logIndex };
}

const book = (name: string, args: Record<string, unknown>, block: number, tx: string, i = 0) => mkLog(oddsBookAbi as Abi, SEPOLIA.oddsBook, name, args, block, tx, i);
const hook = (name: string, args: Record<string, unknown>, block: number, tx: string, i = 0) => mkLog(ensRecordHookAbi as Abi, SEPOLIA.ensRecordHook, name, args, block, tx, i);

/** The probe bet's life on chain, as on Sepolia on 5 December 2026. */
function probeLogs(): RawLog[] {
  const params = encodeAtTime('ETH/USD', AtTimeKind.Above, price18('1378'));
  return [
    hook('Linked', { account: OFFERER, resolver: RESOLVER, dnsName: dnsEncode(NAME) }, 100, 'link'),
    book('OfferPosted', { offerId: 1n, offerer: OFFERER, source: SEPOLIA.atTimeSource, params, offererStake: 1_000_000n, takerStake: 1_000_000n, expiresAt: BigInt(T0 + 600), deadline: 0n, duration: 120n, challengeTo: '0x0000000000000000000000000000000000000000' }, 101, 'post'),
    book('OfferTaken', { offerId: 1n, betId: 1n, taker: TAKER, offererStake: 1_000_000n, takerStake: 1_000_000n, startAt: BigInt(T0 + 40), deadline: BigInt(T0 + 160), sideCloseAt: BigInt(T0 + 100) }, 102, 'take'),
    book('SideBet', { betId: 1n, bettor: BETTOR, onYes: true, amount: 2_000_000n }, 102, 'side', 3),
    book('BetSettled', { betId: 1n, outcome: 1, winner: OFFERER, payout: 1_980_000n, fee: 20_000n }, 103, 'settle', 0),
    hook('RecordUpdated', { account: OFFERER, text: RECORD, written: true }, 103, 'settle', 1),
    book('RecordWritten', { betId: 1n, account: OFFERER }, 103, 'settle', 2),
  ];
}

function fakeChain(logs: RawLog[], head = 110n): ChainReader & { calls: Array<[bigint, bigint]> } {
  const calls: Array<[bigint, bigint]> = [];
  return {
    calls,
    blockNumber: async () => head,
    logs: async (from, to) => {
      calls.push([from, to]);
      return logs.filter((l) => l.blockNumber >= from && l.blockNumber <= to);
    },
    blockTime: async (b) => T0 + Number(b - 100n) * 12,
    text: async (name, key) => {
      if (name !== NAME) return null;
      if (key === 'class') return 'Agent';
      if (key === 'description') return 'A throwaway name for the first live bet.';
      if (key === 'odds-record') return RECORD;
      return null;
    },
  };
}

const hermesJson = (t: number, price: string) =>
  JSON.stringify({
    binary: { encoding: 'hex', data: ['00'] },
    parsed: [{ id: 'ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace', price: { price, conf: '1', expo: -8, publish_time: t } }],
  });

/** A fake Hermes: /latest answers `now`, /{T} answers the update at T. Counts requests. */
function fakeHermes(nowS: () => number, status = 200): Fetcher & { urls: string[] } {
  const urls: string[] = [];
  const f = (async (url: string) => {
    urls.push(url);
    if (status !== 200) return new Response('slow down', { status, headers: { 'retry-after': '45' } });
    const m = /\/v2\/updates\/price\/(latest|\d+)\?/.exec(url);
    const t = m?.[1] === 'latest' ? nowS() : Number(m?.[1]);
    return new Response(hermesJson(t, String(137_800_000_000 + (t % 100) * 1_000_000)), { headers: { 'content-type': 'application/json' } });
  }) as Fetcher & { urls: string[] };
  f.urls = urls;
  return f;
}

function stub(name: string) {
  return env.EVENT_LOG.getByName(name);
}

describe('decoding', () => {
  it('decodes every source params shape into OfferParams', () => {
    expect(decodeParams(SEPOLIA.atTimeSource, encodeAtTime('ETH/USD', AtTimeKind.Above, price18('1378.25')))).toEqual({ template: 'above-below', feed: 'ETH/USD', lineCents: 137825, side: 'above' });
    expect(decodeParams(SEPOLIA.atTimeSource, encodeAtTime('BTC/USD', AtTimeKind.Between, price18('43000'), price18('44000')))).toEqual({ template: 'range', feed: 'BTC/USD', lowCents: 4_300_000, highCents: 4_400_000 });
    expect(decodeParams(SEPOLIA.atTimeSource, encodeAtTime('DOGE/USD', AtTimeKind.UpPct, 1000n))).toEqual({ template: 'moonshot', feed: 'DOGE/USD', lineCents: 0, moveBps: 1000 });
    expect(decodeParams(SEPOLIA.touchSource, encodeTouch('SOL/USD', TouchKind.TouchBelow, price18('50')))).toEqual({ template: 'touch', feed: 'SOL/USD', lineCents: 5000, direction: 'down' });
    expect(decodeParams(SEPOLIA.touchSource, encodeTouch('ETH/USD', TouchKind.MoveEitherPct, 150n))).toEqual({ template: 'big-move', feed: 'ETH/USD', moveBps: 150 });
    expect(decodeParams(SEPOLIA.headToHeadSource, encodeHeadToHead('ETH/USD', 'BTC/USD'))).toEqual({ template: 'head-to-head', a: 'ETH/USD', b: 'BTC/USD' });
    expect(decodeParams(SEPOLIA.usdc, '0x')).toBeNull();
  });

  it('decodes logs and DNS names, and ignores other contracts', () => {
    const [linked, posted] = probeLogs();
    const d = decodeLog(linked!);
    expect(d?.name).toBe('Linked');
    expect(dnsDecode((d as { args: { dnsName: Hex } }).args.dnsName)).toBe(NAME);
    expect(decodeLog(posted!)?.name).toBe('OfferPosted');
    expect(decodeLog({ ...posted!, address: SEPOLIA.usdc })).toBeNull();
    expect(chainId('o-7', 'o')).toBe(7);
    expect(chainId('b-3', 'b')).toBe(3);
    expect(chainId('o-x', 'o')).toBeNull();
  });

  it('parses odds-record text into a profile record', () => {
    expect(parseOddsRecord(RECORD)).toEqual({ bets: 1, won: 1, lost: 0, net: '980000' });
    expect(parseOddsRecord('v1 bets=17 won=12 lost=5 net=-31.2')).toEqual({ bets: 17, won: 12, lost: 5, net: '-31200000' });
    expect(parseOddsRecord('v1 bets=0 won=0 lost=0 net=+0.00')).toEqual({ bets: 0, won: 0, lost: 0, net: '0' });
    expect(parseOddsRecord('garbage')).toBeNull();
    expect(parseOddsRecord(null)).toBeNull();
  });
});

describe('indexer', () => {
  it('turns chain logs into tables and events, in order, each once', async () => {
    const log = stub('live-index-1');
    const chain = fakeChain(probeLogs());
    const first = await runInDurableObject(log, async (i: EventLog) => {
      const live = i.liveState({ chain, fetcher: fakeHermes(() => T0 + 400), deployBlock: 100n });
      return live.indexer.step({ deployBlock: 100n, now: (T0 + 400) * 1000 });
    });
    expect(first.to).toBe(110n);
    // Linked and RecordWritten make no event of their own; offer 1's take window is still open.
    expect(first.events.map((e) => e.type)).toEqual(['offer.posted', 'offer.taken', 'sidebet.placed', 'bet.settled', 'record.written']);
    const seqs = first.events.map((e) => e.seq);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);
    const posted = first.events[0] as EventEnvelope<'offer.posted'>;
    expect(posted.ts).toBe((T0 + 12) * 1000);
    expect(posted.data).toMatchObject({ txHash: keccak256(toHex('post')), block: 101 });
    expect(first.events[2]!.data).toMatchObject({ txHash: keccak256(toHex('side')), block: 102 });
    expect(posted.data.offer).toMatchObject({ id: 'o-1', template: 'above-below', offerer: { ensName: NAME, kind: 'agent' }, offererStake: '1000000', takerStake: '1000000', status: 'open' });
    const taken = first.events[1] as EventEnvelope<'offer.taken'>;
    expect(taken.data.bet).toMatchObject({ id: 'b-1', status: 'live', startAt: (T0 + 40) * 1000, deadline: (T0 + 160) * 1000, taker: { ensName: shortAddress(TAKER), kind: 'person' } });
    expect(first.events[3]!.data).toMatchObject({ betId: 'b-1', outcome: 'offerer', payout: '1980000' });
    expect(first.events[4]!.data).toMatchObject({ name: NAME, key: 'odds-record', value: RECORD });

    // The same logs again (a re-read range) add nothing.
    const again = await runInDurableObject(log, async (i: EventLog) => {
      const live = i.liveState();
      const replay = await live.indexer.apply(probeLogs().map((l) => decodeLog(l)!));
      const step = await live.indexer.step({ deployBlock: 100n, now: (T0 + 400) * 1000 });
      return { replay: replay.length, step: step.events.length, latest: i.latestSeq() };
    });
    expect(again).toEqual({ replay: 0, step: 0, latest: seqs.at(-1) });
    // The cursor was persisted: the second step asked for nothing.
    expect(chain.calls).toEqual([[100n, 110n]]);

    // Catch-up by sequence, oldest first.
    const after = await log.list(seqs[1]!, 100);
    expect(after.map((e) => e.seq)).toEqual(seqs.slice(2));
    expect(after.map((e) => e.type)).toEqual(['sidebet.placed', 'bet.settled', 'record.written']);
  });

  it('reads in chunks and expires an untaken offer exactly once', async () => {
    const log = stub('live-index-2');
    const params = encodeTouch('BTC/USD', TouchKind.TouchAbove, price18('45000'));
    const logs = [book('OfferPosted', { offerId: 2n, offerer: OFFERER, source: SEPOLIA.touchSource, params, offererStake: 2_000_000n, takerStake: 5_000_000n, expiresAt: BigInt(T0 + 60), deadline: BigInt(T0 + 3_600), duration: 0n, challengeTo: TAKER }, 105, 'post2')];
    const chain = fakeChain(logs, 130n);
    const res = await runInDurableObject(log, async (i: EventLog) => {
      const live = i.liveState({ chain, fetcher: fakeHermes(() => T0), deployBlock: 100n });
      const a = await live.indexer.step({ deployBlock: 100n, chunk: 10, maxChunks: 2, now: (T0 + 30) * 1000 });
      const b = await live.indexer.step({ deployBlock: 100n, chunk: 10, maxChunks: 2, now: (T0 + 120) * 1000 });
      const c = await live.indexer.step({ deployBlock: 100n, chunk: 10, maxChunks: 2, now: (T0 + 180) * 1000 });
      return [a, b, c].map((r) => ({ to: r.to, types: r.events.map((e) => e.type) }));
    });
    expect(chain.calls).toEqual([[100n, 109n], [110n, 119n], [120n, 129n], [130n, 130n]]);
    expect(res).toEqual([
      { to: 119n, types: ['offer.posted', 'challenge.sent'] },
      { to: 130n, types: ['offer.expired'] },
      { to: 130n, types: [] },
    ]);
  });

  it('broadcasts indexed events to WebSocket clients', async () => {
    const log = stub('live-ws');
    const res = await log.fetch('http://do/ws', { headers: { upgrade: 'websocket' } });
    const ws = res.webSocket!;
    const got: Array<{ type?: string }> = [];
    const done = new Promise<void>((resolve) =>
      ws.addEventListener('message', (m) => {
        got.push(JSON.parse(m.data as string));
        if (got.length === 6) resolve();
      }),
    );
    ws.accept();
    await runInDurableObject(log, async (i: EventLog) => {
      await i.liveState({ chain: fakeChain(probeLogs()), fetcher: fakeHermes(() => T0 + 400), deployBlock: 100n }).indexer.step({ deployBlock: 100n, now: (T0 + 400) * 1000 });
    });
    await done;
    expect(got.slice(1).map((m) => m.type)).toEqual(['offer.posted', 'offer.taken', 'sidebet.placed', 'bet.settled', 'record.written']);
    ws.close(1000, 'done');
  });
});

describe('live reads', () => {
  it('serves the board, the bet, the profile and the feed in the fixtures shapes', async () => {
    const log = stub('live-reads');
    const out = await runInDurableObject(log, async (i: EventLog) => {
      const hermes = fakeHermes(() => Math.floor(Date.now() / 1000));
      const live = i.liveState({ chain: fakeChain(probeLogs()), fetcher: hermes, deployBlock: 100n });
      await live.indexer.step({ deployBlock: 100n });
      // Two ticks: the first fills the bet's start price, the next its deadline price.
      await live.tick(Date.now());
      await live.tick(Date.now() + 3_500);
      return {
        board: await live.board(),
        bet: await live.betById('b-1'),
        profile: await live.profile(NAME),
        feed: await live.feed(0, 2),
        people: await live.people(),
        missing: await live.betById('b-9').catch((e: Error) => e.message),
        urls: hermes.urls,
      };
    });
    expect(out.urls.some((u) => u.includes(`/v2/updates/price/${T0 + 40}?`))).toBe(true);
    expect(out.urls.some((u) => u.includes(`/v2/updates/price/${T0 + 160}?`))).toBe(true);

    expect(out.board.offers).toEqual([]);
    expect(out.board.bets.map((b) => b.id)).toEqual(['b-1']);
    expect(out.board.sidePools[0]).toMatchObject({ betId: 'b-1', yesTotal: '2000000', noTotal: '0' });
    expect(out.board.people[NAME]).toEqual({ name: NAME, kind: 'agent', record: { bets: 1, won: 1, lost: 0, net: '980000' } });
    expect(out.board.feeds.find((f) => f.symbol === 'ETH/USD')?.price).toBeGreaterThan(1000);

    expect(out.bet.bet).toMatchObject({ id: 'b-1', status: 'settled', outcome: 'offerer', offer: { id: 'o-1', status: 'taken', params: { template: 'above-below', lineCents: 137800 } } });
    expect(out.bet.bet.settleTx).toBe(keccak256(toHex('settle')));
    expect(out.bet.bet.startPrices?.['ETH/USD']).toBe(137840);
    expect(out.bet.startPrices['ETH/USD']).toBeCloseTo(1378.4, 6);
    expect(out.bet.recordAfter).toBe(RECORD);
    expect(out.bet.sidePool?.entries[0]?.party.address).toBe(BETTOR);

    expect(out.profile.profile).toMatchObject({ name: NAME, kind: 'agent', address: OFFERER, record: { bets: 1, won: 1, lost: 0, net: '980000' }, description: 'A throwaway name for the first live bet.' });
    expect(out.profile.bets.map((b) => b.id)).toEqual(['b-1']);

    expect(out.feed.events.map((e) => e.type)).toEqual(['record.written', 'bet.settled']);
    expect(out.feed.latestSeq).toBe(out.feed.events[0]!.seq);
    expect(out.people.people.map((p) => p.name)).toEqual([NAME]);
    expect(out.missing).toBe('no bet b-9');
  });
});

describe('prices', () => {
  it('polls Hermes in one batch, keeps history and interpolates the trail', async () => {
    const log = stub('live-prices');
    const out = await runInDurableObject(log, async (i: EventLog) => {
      let nowS = T0;
      const hermes = fakeHermes(() => nowS);
      const live = i.liveState({ chain: fakeChain([]), fetcher: hermes, deployBlock: 100n });
      await live.prices.poll(T0 * 1000);
      const tooSoon = await live.prices.poll(T0 * 1000 + 1_000);
      nowS = T0 + 10;
      await live.prices.poll((T0 + 10) * 1000);
      return {
        requests: hermes.urls.length,
        batched: hermes.urls[0]!.split('ids[]=').length - 1,
        tooSoon,
        series: live.prices.series('ETH/USD', T0 * 1000, (T0 + 10) * 1000, 5_000),
      };
    });
    expect(out.requests).toBe(2);
    expect(out.batched).toBe(13);
    expect(out.tooSoon).toBe(0);
    expect(out.series.map(([t]) => t)).toEqual([T0 * 1000, (T0 + 5) * 1000, (T0 + 10) * 1000]);
    [1378, 1378.05, 1378.1].forEach((p, k) => expect(out.series[k]![1]).toBeCloseTo(p, 6));
  });

  it('backs off after a 429', async () => {
    const log = stub('live-429');
    const out = await runInDurableObject(log, async (i: EventLog) => {
      const hermes = fakeHermes(() => T0, 429);
      const live = i.liveState({ chain: fakeChain([]), fetcher: hermes, deployBlock: 100n });
      const err = await live.prices.poll(T0 * 1000).catch((e: Error) => e.message);
      return { err, later: live.prices.canRequest(T0 * 1000 + 10_000), after: live.prices.canRequest(T0 * 1000 + 46_000), requests: hermes.urls.length };
    });
    expect(out).toEqual({ err: 'rate limited', later: false, after: true, requests: 1 });
  });
});

// ---- titles, the Hall and marks (D54–D56) -------------------------------------------------

const MAYA = getAddress('0x84da8d6a9a0313463bc0d9191f4c384b69eca000');
const LEO = getAddress('0xc156f3a10a8cbe139c21fada3bc311110999f078');
const TITLE_ID = keccak256(toHex('sol-sprint'));
const titlesLog = (name: string, args: Record<string, unknown>, block: number, tx: string, i = 0) => mkLog(titlesAbi as Abi, SEPOLIA.titles, name, args, block, tx, i);

function titleLogs(): RawLog[] {
  return [
    hook('Linked', { account: MAYA, resolver: MAYA, dnsName: dnsEncode('maya.oddsdesk.eth') }, 100, 'link-maya'),
    hook('Linked', { account: LEO, resolver: LEO, dnsName: dnsEncode('leo.oddsdesk.eth') }, 100, 'link-leo', 1),
    titlesLog('TitleCreated', { id: TITLE_ID, label: 'sol-sprint', topic: 'Best on where SOL closes', source: SEPOLIA.atTimeSource, feedId: `0x${'ef'.repeat(32)}`, lease: 600n }, 101, 'create'),
    titlesLog('TitleWon', { id: TITLE_ID, betId: 1_000_000n, holder: MAYA, from: '0x0000000000000000000000000000000000000000', expiry: BigInt(T0 + 600) }, 102, 'won'),
    hook('MarkWritten', { betId: 1_000_001n, loser: LEO, winner: MAYA, by: 'maya.oddsdesk.eth', written: true }, 103, 'defend', 0),
    titlesLog('TitleDefended', { id: TITLE_ID, betId: 1_000_001n, holder: MAYA, defences: 2, expiry: BigInt(T0 + 900) }, 103, 'defend', 1),
    titlesLog('ChampionCrowned', { id: TITLE_ID, hallLabel: 'sol-sprint-1', holder: MAYA, defences: 2, citation: 'maya.oddsdesk.eth: 2 straight defences of sol-sprint.title.oddsdesk.eth' }, 103, 'defend', 2),
    titlesLog('TitleLapsed', { id: TITLE_ID, holder: MAYA, defences: 2, expiredAt: BigInt(T0 + 900) }, 104, 'vacate'),
  ];
}

describe('indexer: titles, the Hall and marks', () => {
  it('emits title, mark and champion events and fills the Hall and marks', async () => {
    const log = stub('live-grid-1');
    const res = await runInDurableObject(log, async (i: EventLog) => {
      const live = i.liveState({ chain: fakeChain(titleLogs()), fetcher: fakeHermes(() => T0), deployBlock: 100n });
      const step = await live.indexer.step({ deployBlock: 100n, now: (T0 + 100) * 1000 });
      return { types: step.events.map((e) => e.type), first: step.events[0]!.data, champions: await live.champions(), marks: await live.marks('leo.oddsdesk.eth'), moments: await live.titleMoments() };
    });
    expect(res.types).toEqual(['title.won', 'mark.written', 'title.defended', 'champion.crowned', 'title.lapsed']);
    expect(res.first).toMatchObject({ title: 'sol-sprint.title.oddsdesk.eth', holder: 'maya.oddsdesk.eth', from: null, betId: 'b-1000000' });
    expect(res.champions.champions.map((c) => c.name)).toEqual(['sol-sprint-1.hall.oddsdesk.eth']);
    expect(res.marks.marks.map((m) => [m.on, m.by, m.betId])).toEqual([['leo.oddsdesk.eth', 'maya.oddsdesk.eth', 'b-1000001']]);
    expect(res.moments.map((x) => [x.kind, x.holder, x.from])).toEqual([
      ['lapsed', null, 'maya.oddsdesk.eth'],
      ['defended', 'maya.oddsdesk.eth', null],
      ['won', 'maya.oddsdesk.eth', null],
    ]);
  });
});

// ---- D79 cups. Kept in this file: a second test file that imports `cloudflare:test` crashes the reused workerd
// after this one ("Message is too large"), so test/cups.test.ts stays free of it. --------------------------------

const CUPS = getAddress('0x00000000000000000000000000000000000c0b5a');
const CUP_DESK = getAddress('0x84da8d6a9a0313463bc0d9191f4c384b69eca000');
const CUP_MAYA = getAddress('0xc156f3a10a8cbe139c21fada3bc311110999f078');
const cupLog = (name: string, args: Record<string, unknown>, block: number, tx: string, i = 0) => mkLog(cupsAbi as Abi, CUPS, name, args, block, tx, i);

function cupLogs(): RawLog[] {
  const params = encodeAtTime('ETH/USD', AtTimeKind.Above, price18('1378'));
  return [
    hook('Linked', { account: CUP_DESK, resolver: CUP_DESK, dnsName: dnsEncode('agent.oddsdesk.eth') }, 100, 'link-desk'),
    hook('Linked', { account: CUP_MAYA, resolver: CUP_MAYA, dnsName: dnsEncode('maya.oddsdesk.eth') }, 100, 'link-maya', 1),
    cupLog('CupLaunched', { cupId: 1n, launcher: CUP_DESK, bounty: 20_000_000n, rule: 0, winsNeeded: 1, distinctOpponents: true, verifiedOnly: false, startsAt: BigInt(T0), endsAt: BigInt(T0 + 3_600) }, 101, 'launch'),
    cupLog('CupNamed', { cupId: 1n, resolver: CUP_DESK, dnsName: dnsEncode('agentic-markets.cup.oddsdesk.eth') }, 102, 'name'),
    book('OfferPosted', { offerId: 1_000_000n, offerer: CUP_DESK, source: SEPOLIA.atTimeSource, params, offererStake: 2_000_000n, takerStake: 2_000_000n, expiresAt: BigInt(T0 + 600), deadline: 0n, duration: 120n, challengeTo: '0x0000000000000000000000000000000000000000' }, 103, 'post'),
    book('OfferTaken', { offerId: 1_000_000n, betId: 1_000_000n, taker: CUP_MAYA, offererStake: 2_000_000n, takerStake: 2_000_000n, startAt: BigInt(T0 + 40), deadline: BigInt(T0 + 160), sideCloseAt: BigInt(T0 + 100) }, 104, 'take'),
    book('BetSettled', { betId: 1_000_000n, outcome: 2, winner: CUP_MAYA, payout: 3_960_000n, fee: 40_000n }, 105, 'settle'),
    cupLog('CupWon', { cupId: 1n, winner: CUP_MAYA, bounty: 20_000_000n, betIds: [1_000_000n] }, 106, 'claim'),
  ];
}

describe('indexer: cups', () => {
  it('announces a cup when it is named, then its winner, and serves the settled bets and claim', async () => {
    const log = stub('live-cups-1');
    const res = await runInDurableObject(log, async (i: EventLog) => {
      const live = i.liveState({ chain: fakeChain(cupLogs()), fetcher: fakeHermes(() => T0 + 200), deployBlock: 100n, cups: CUPS });
      const step = await live.indexer.step({ deployBlock: 100n, now: (T0 + 200) * 1000 });
      const cupEvents = step.events.filter((e) => e.type.startsWith('cup.'));
      return { cupEvents: cupEvents.map((e) => [e.type, e.data]), bets: await live.cupBets(T0, T0 + 3_600), claims: await live.cupClaims() };
    });
    expect(res.cupEvents).toEqual([
      [
        'cup.launched',
        expect.objectContaining({ cup: 'agentic-markets.cup.oddsdesk.eth', title: 'Agentic Markets Cup', launcher: 'agent.oddsdesk.eth', bounty: '20000000', winsNeeded: 1, rule: 'house-offers', startsAt: T0 * 1000, endsAt: (T0 + 3_600) * 1000 }),
      ],
      ['cup.won', expect.objectContaining({ cup: 'agentic-markets.cup.oddsdesk.eth', winner: 'maya.oddsdesk.eth', bounty: '20000000', betIds: ['b-1000000'] })],
    ]);
    expect(res.bets).toEqual([{ id: 'b-1000000', winner: CUP_MAYA.toLowerCase(), loser: CUP_DESK.toLowerCase(), winnerName: 'maya.oddsdesk.eth', startAtS: T0 + 40, deadlineS: T0 + 160 }]);
    expect(res.claims['agentic-markets.cup.oddsdesk.eth']).toBe(keccak256(toHex('claim')));
  });
});
