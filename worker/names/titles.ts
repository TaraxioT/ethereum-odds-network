// Titles and the Hall, read live (DATA=live).
//
// A title is a leased ENS name under title.<parent> (e.g. eth-touch.title.oddsdesk.eth) that the Titles
// contract renews when its holder defends it. Who holds it is read through the Universal Resolver, as every
// client would: a lapsed title no longer resolves, so it shows as vacant. The Titles contract supplies the
// list, the topics and the lease end.
//
// `vacateLapsed` is the keeper's job: once a lease ends undefended, it calls Titles.vacate so the lapse is a
// transaction on chain (TitleLapsed -> the 'title.lapsed' event).

import { encodeFunctionData } from 'viem';
import { titlesAbi } from '../../core/abi';
import { SEPOLIA } from '../../core/chain';
import type { Title } from '../../core/grid';
import type { Hex } from '../../core/types';
import { ensText } from '../live/ens';
import { publicClient, relayerAccount } from '../live/clients';
import { sendCalls } from '../live/tx';
import { currentName } from '../agents/roster';
import { liveSnapshot, snapshot } from '../snapshot';

interface OnChainTitle {
  id: Hex;
  label: string;
  topic: string;
  /** Holder in the contract's state (still set after a lapse until `vacate`). */
  holder: Hex;
  defences: number;
  /** Lease end on ENS, unix seconds (0 = never claimed). */
  expiry: number;
}

const ZERO = /^0x0{40}$/i;

/** Every title in the Titles contract with its lease end (one multicall). */
export async function titlesOnChain(env: Env): Promise<OnChainTitle[]> {
  const pc = publicClient(env);
  const count = Number(await pc.readContract({ address: SEPOLIA.titles, abi: titlesAbi, functionName: 'titleCount' }));
  if (count === 0) return [];
  const ids = (await pc.multicall({
    allowFailure: false,
    contracts: Array.from({ length: count }, (_, i) => ({ address: SEPOLIA.titles, abi: titlesAbi, functionName: 'titleIds', args: [BigInt(i)] }) as const),
  })) as Hex[];
  const rows = await pc.multicall({
    allowFailure: false,
    contracts: ids.flatMap((id) => [
      { address: SEPOLIA.titles, abi: titlesAbi, functionName: 'getTitle', args: [id] } as const,
      { address: SEPOLIA.titles, abi: titlesAbi, functionName: 'status', args: [id] } as const,
    ]),
  });
  return ids.map((id, i) => {
    const t = rows[2 * i] as { label: string; topic: string; holder: Hex; defences: number };
    const [, expiry] = rows[2 * i + 1] as readonly [Hex, bigint, boolean];
    return { id, label: t.label, topic: t.topic, holder: t.holder, defences: Number(t.defences), expiry: Number(expiry) };
  });
}

/** GET /api/titles (live): the holder and defences come from ENS through the Universal Resolver. */
export async function readTitles(env: Env): Promise<Title[]> {
  const chain = await titlesOnChain(env);
  return Promise.all(
    chain.map(async (t) => {
      const name = `${t.label}.${SEPOLIA.titleParent}`;
      let holder: string | null = null;
      let defences = 0;
      if (t.expiry * 1000 > Date.now()) {
        try {
          const [h, d] = await Promise.all([ensText(env, name, 'holder'), ensText(env, name, 'defences')]);
          // A title won before D62 still names the flat holder on ENS (pairs.oddsdesk.eth); show the name it is now.
          holder = h.value ? currentName(h.value) : null;
          defences = Number(d.value) || 0;
        } catch {
          holder = null; // the name does not resolve: vacant
        }
      }
      return { name, topic: t.topic, holder, expiresAt: t.expiry * 1000, defences };
    }),
  );
}

/**
 * The titles, served from a last-good snapshot (worker/snapshot.ts): fresh for a minute, the live
 * read waited on for at most 1.5 s, otherwise refreshed in the background. A lease that ended since
 * the snapshot shows as vacant at once.
 */
export async function cachedTitles(env: Env, ctx?: ExecutionContext): Promise<Title[]> {
  const titles = await snapshot(liveSnapshot(env, ctx, 'titles', 10_000), () => readTitles(env));
  const now = Date.now();
  return titles.map((t) => (t.holder && t.expiresAt <= now ? { ...t, holder: null } : t));
}

/** Keeper job: record on chain every lease that ended undefended. Returns the vacate transactions sent. */
export async function vacateLapsed(env: Env, now = Date.now()): Promise<Array<{ title: string; txHash: Hex }>> {
  const due = (await titlesOnChain(env)).filter((t) => !ZERO.test(t.holder) && t.expiry > 0 && t.expiry * 1000 <= now);
  const out: Array<{ title: string; txHash: Hex }> = [];
  for (const t of due) {
    const [tx] = await sendCalls(env, relayerAccount(env), [
      { to: SEPOLIA.titles, data: encodeFunctionData({ abi: titlesAbi, functionName: 'vacate', args: [t.id] }), label: `vacate:${t.label}` },
    ]);
    if (tx) out.push({ title: `${t.label}.${SEPOLIA.titleParent}`, txHash: tx.hash });
  }
  return out;
}
