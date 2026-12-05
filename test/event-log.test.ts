import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('EventLog', () => {
  it('assigns strictly increasing seq numbers', async () => {
    const log = env.EVENT_LOG.getByName('order-test');
    const seqs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const e = await log.append('follow', { from: `a${i}.odds-demo.eth`, to: 'house.odds-demo.eth' });
      seqs.push(e.seq);
      expect(e.type).toBe('follow');
      expect(typeof e.ts).toBe('number');
    }
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]!).toBeGreaterThan(seqs[i - 1]!);
    expect(await log.latestSeq()).toBe(seqs.at(-1));
  });

  it('list(after) returns only later events, in order', async () => {
    const log = env.EVENT_LOG.getByName('list-test');
    const appended = [];
    for (let i = 0; i < 6; i++) {
      appended.push(
        await log.append('agent.action', { agent: 'house.odds-demo.eth', action: `step ${i}`, reason: 'test' }),
      );
    }
    const cut = appended[2]!.seq;
    const later = await log.list(cut, 100);
    expect(later.map((e) => e.seq)).toEqual(appended.slice(3).map((e) => e.seq));
    expect(later.every((e) => e.seq > cut)).toBe(true);
    expect(later[0]!.data).toEqual({ agent: 'house.odds-demo.eth', action: 'step 3', reason: 'test' });

    const limited = await log.list(0, 2);
    expect(limited.map((e) => e.seq)).toEqual(appended.slice(0, 2).map((e) => e.seq));
    expect(await log.list(appended.at(-1)!.seq, 10)).toEqual([]);
  });

  it('seed fills only an empty log', async () => {
    const log = env.EVENT_LOG.getByName('seed-test');
    const n = await log.seed([
      { ts: 1, type: 'follow', data: { from: 'a.eth', to: 'b.eth' } },
      { ts: 2, type: 'follow', data: { from: 'b.eth', to: 'a.eth' } },
    ]);
    expect(n).toBe(2);
    expect(await log.seed([{ type: 'follow', data: { from: 'c.eth', to: 'a.eth' } }])).toBe(0);
    expect((await log.list(0, 10)).map((e) => e.ts)).toEqual([1, 2]);
  });

  it('broadcasts appended events to WebSocket clients', async () => {
    const log = env.EVENT_LOG.getByName('ws-test');
    const res = await log.fetch('http://do/ws', { headers: { upgrade: 'websocket' } });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const messages: unknown[] = [];
    const got = new Promise<void>((resolve) => {
      ws.addEventListener('message', (m) => {
        messages.push(JSON.parse(m.data as string));
        if (messages.length === 2) resolve();
      });
    });
    ws.accept();
    const appended = await log.append('reaction', { betId: 'b-1', from: 'maya.odds-demo.eth', emoji: '🔥' });
    await got;
    expect(messages[0]).toEqual({ hello: { latestSeq: 0 } });
    expect(messages[1]).toEqual(appended);
    ws.close(1000, 'done');
  });
});
