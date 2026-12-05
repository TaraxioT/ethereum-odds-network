// Titles, the Hall and marks: book routing, decoding the new contract events, the indexer's
// events and tables, and the fixture routes.

import { encodeAbiParameters, encodeEventTopics, getAddress, keccak256, toBytes, toHex, type Abi, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';
import { ensRecordHookAbi, oddsBookAbi, titlesAbi } from '../core/abi';
import { bookFor, dnsEncode, SEPOLIA, sourceKind } from '../core/chain';
import { decodeLog, type RawLog } from '../worker/live/decode';


const MAYA = getAddress('0x84da8d6a9a0313463bc0d9191f4c384b69eca000');
const LEO = getAddress('0xc156f3a10a8cbe139c21fada3bc311110999f078');
const T0 = 1_796_440_000;
const TITLE = keccak256(toBytes('sol-sprint'));

function mkLog(abi: Abi, address: Hex, eventName: string, args: Record<string, unknown>, block: number, tx: string, logIndex = 0): RawLog {
  const ev = abi.find((x) => x.type === 'event' && x.name === eventName) as unknown as { inputs: Array<{ name: string; type: string; indexed?: boolean }> };
  const topics = encodeEventTopics({ abi, eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain.map((i) => ({ type: i.type })), plain.map((i) => args[i.name]) as never);
  return { address, topics, data, blockNumber: BigInt(block), transactionHash: keccak256(toHex(tx)), logIndex };
}

const hook = (n: string, a: Record<string, unknown>, b: number, tx: string, i = 0) => mkLog(ensRecordHookAbi as Abi, SEPOLIA.ensRecordHook, n, a, b, tx, i);
const titles = (n: string, a: Record<string, unknown>, b: number, tx: string, i = 0) => mkLog(titlesAbi as Abi, SEPOLIA.titles, n, a, b, tx, i);

function logs(): RawLog[] {
  return [
    hook('Linked', { account: MAYA, resolver: MAYA, dnsName: dnsEncode('maya.odds-zzcvgh.eth') }, 100, 'link-maya'),
    hook('Linked', { account: LEO, resolver: LEO, dnsName: dnsEncode('leo.odds-zzcvgh.eth') }, 100, 'link-leo', 1),
    titles('TitleCreated', { id: TITLE, label: 'sol-sprint', topic: 'Best on where SOL closes', source: SEPOLIA.atTimeSource, feedId: `0x${'ef'.repeat(32)}`, lease: 600n }, 101, 'create'),
    titles('TitleWon', { id: TITLE, betId: 1_000_000n, holder: MAYA, from: '0x0000000000000000000000000000000000000000', expiry: BigInt(T0 + 600) }, 102, 'won'),
    hook('MarkWritten', { betId: 1_000_001n, loser: LEO, winner: MAYA, by: 'maya.odds-zzcvgh.eth', written: true }, 103, 'defend', 0),
    titles('TitleDefended', { id: TITLE, betId: 1_000_001n, holder: MAYA, defences: 2, expiry: BigInt(T0 + 900) }, 103, 'defend', 1),
    titles('ChampionCrowned', { id: TITLE, hallLabel: 'sol-sprint-1', holder: MAYA, defences: 2, citation: 'maya.odds-zzcvgh.eth: 2 straight defences of sol-sprint.title.odds-zzcvgh.eth' }, 103, 'defend', 2),
    titles('TitleLapsed', { id: TITLE, holder: MAYA, defences: 2, expiredAt: BigInt(T0 + 900) }, 104, 'vacate'),
  ];
}

describe('book routing (D53)', () => {
  it('sends ids from firstId to OddsBook v2 and lower ids to the legacy book', () => {
    expect(bookFor(SEPOLIA.firstId)).toBe(SEPOLIA.oddsBook);
    expect(bookFor(SEPOLIA.firstId - 1n)).toBe(SEPOLIA.legacy.oddsBook);
    expect(bookFor(7)).toBe(SEPOLIA.legacy.oddsBook);
    expect(sourceKind(SEPOLIA.legacy.touchSource)).toBe('touch');
    expect(sourceKind(SEPOLIA.atTimeSource)).toBe('atTime');
  });

  it('decodes logs from the legacy book and the v2 contracts, and nothing else', () => {
    const legacy = { ...mkLog(oddsBookAbi as Abi, SEPOLIA.legacy.oddsBook, 'BetRefunded', { betId: 3n }, 100, 'r') };
    expect(decodeLog(legacy)?.name).toBe('BetRefunded');
    expect(decodeLog(logs()[3]!)?.name).toBe('TitleWon');
    expect(decodeLog(logs()[4]!)?.name).toBe('MarkWritten');
    expect(decodeLog({ ...logs()[3]!, address: SEPOLIA.usdc })).toBeNull();
  });
});
