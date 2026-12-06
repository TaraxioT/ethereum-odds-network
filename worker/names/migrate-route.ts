// POST /admin/names/migrate-resolvers (Bearer ADMIN_TOKEN, DATA=live), D84: move every live name to a fresh
// resolver where the record hook that writes both sides holds `odds-record` (worker/names/migrate.ts).
//
// Body (all optional):
//   names   ["maya", "targets.agent.oddsdesk.eth", ...]: only these (stored labels or full names)
//   limit   names that send transactions in this call (default 2); the rest are listed in `pending`. Call again
//           until `pending` is empty: every step re-reads the chain, so a timeout or a failure just resumes.
//   dryRun  read only: what each name would copy (records, roles), nothing sent
//   verify  also read back names that are already done
//
// Names come from the fleet (the Agents object: the desk, departments, workers) and from the names object
// (people and people's agents). Lapsed names are skipped; cup names are never moved (see migrate.ts).

import { decodeFunctionResult, encodeFunctionData, hexToBytes, namehash, parseAbi, parseEventLogs } from 'viem';
import { ensRecordHookAbi, oddsBookAbi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import type { Hex } from '../../core/types';
import { HOUSE_LABEL } from '../agents/roster';
import { AGENTS_NAME } from '../durable/agents';
import { NAMES_NAME } from '../durable/names';
import { bearerMatches, error, json } from '../http';
import { publicClient, relayerAccount } from '../live/clients';
import { sendCalls } from '../live/tx';
import { agentWallet, allowWorkerRecords, ensureWallet, findWallet, testUserLabel } from '../wallets';
import { fullName } from './issue';
import { migrateName, zeroAddress, type MigrationTarget, type NameReport } from './migrate';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Test users are test-0 .. test-N (worker/session.ts); a few spare slots. */
const TEST_USERS = 10;

export async function collectTargets(env: Env): Promise<MigrationTarget[]> {
  const targets: MigrationTarget[] = [];
  const seen = new Set<string>();

  const fleet = await env.AGENTS.getByName(AGENTS_NAME).migrationRows();
  for (const r of fleet) {
    if (zeroAddress(r.address)) continue;
    seen.add(r.label);
    targets.push({
      label: r.label,
      account: r.address as Hex,
      stored: (r.resolver as Hex | null) ?? null,
      setState: async (resolver) => {
        await env.AGENTS.getByName(AGENTS_NAME).setResolver(r.label, resolver);
      },
      setWallet: async (resolver) => {
        await agentWallet(env, r.label, resolver, r.parent);
        // D74: a department writes its workers' jobs (`settings`), so their resolvers join its policy.
        if (r.parent && r.parent !== HOUSE_LABEL) await allowWorkerRecords(env, r.parent, resolver);
        return `policy of ${r.label}'s wallet${r.parent && r.parent !== HOUSE_LABEL ? ` and ${r.parent}'s` : ''} updated`;
      },
    });
  }

  const names = await env.NAMES.getByName(NAMES_NAME).migrationRows();
  let testUsers: Array<{ label: string; address: Hex }> | null = null;
  for (const r of names) {
    if (seen.has(r.label)) continue;
    seen.add(r.label);
    targets.push({
      label: r.label,
      account: r.address,
      stored: (r.resolver as Hex | null) ?? null,
      setState: async (resolver) => {
        await env.NAMES.getByName(NAMES_NAME).setResolver(r.label, resolver);
      },
      setWallet: async (resolver) => {
        if (r.kind === 'agent' && r.wallet) {
          await ensureWallet(env, r.wallet, 'user-agent', { resolver });
          return `policy of ${r.wallet} updated`;
        }
        if (!r.held) return 'a wallet we do not hold (nothing to update)';
        testUsers ??= (await Promise.all(Array.from({ length: TEST_USERS }, (_, n) => findWallet(env, testUserLabel(n)).catch(() => null)))).flatMap((w) =>
          w ? [{ label: w.label, address: w.address }] : [],
        );
        const w = testUsers.find((x) => same(x.address, r.address));
        if (!w) return 'held wallet not found among the test users';
        await ensureWallet(env, w.label, 'test-user', { resolver });
        return `policy of ${w.label} updated`;
      },
    });
  }
  return targets;
}

export async function adminMigrateResolvers(req: Request, env: Env): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  if (env.DATA !== 'live') return error(409, 'live only');
  if (!SEPOLIA.previousHook) return error(409, 'deployments/sepolia.json has no takerRecords contracts yet (D84): deploy them and fill takerRecords first');
  const body = (await req.json().catch(() => ({}))) as { names?: unknown; limit?: unknown; dryRun?: unknown; verify?: unknown };
  if (body.names !== undefined && !(Array.isArray(body.names) && body.names.every((n) => typeof n === 'string'))) return error(400, 'names must be a list of names');
  const limit = typeof body.limit === 'number' && body.limit > 0 ? Math.floor(body.limit) : 2;
  const dryRun = body.dryRun === true;
  const verify = body.verify === true;

  let targets = await collectTargets(env);
  if (Array.isArray(body.names)) {
    const want = new Set((body.names as string[]).map((n) => n.toLowerCase()));
    targets = targets.filter((t) => want.has(t.label.toLowerCase()) || want.has(fullName(t.label).toLowerCase()));
  }
  const reports: NameReport[] = [];
  const pending: string[] = [];
  let busy = 0;
  for (const t of targets) {
    if (busy >= limit) {
      pending.push(fullName(t.label));
      continue;
    }
    const r = await migrateName(env, t, { dryRun, verify });
    reports.push(r);
    if (r.steps.some((s) => s.txs.length > 0)) busy++;
  }
  const failed = reports.filter((r) => r.status === 'failed' || (r.verify && !r.verify.ok)).map((r) => r.name);
  return json({
    hook: SEPOLIA.ensRecordHook,
    previousHook: SEPOLIA.previousHook,
    dryRun,
    summary: Object.fromEntries(['migrated', 'already', 'skipped', 'planned', 'failed'].map((s) => [s, reports.filter((r) => r.status === s).map((r) => r.name)])),
    failed,
    pending,
    reports,
  });
}

// ---- POST /admin/names/backfill-takers ------------------------------------------------------------------------
//
// D84: the hook before this one counted only offerers. `backfillTakers(betIds)` on the new hook counts the taker's
// side of each bet that settled (or refunded) on OddsBook v2 before the switch, once per bet, from the book's own
// numbers; anyone may call it, the relayer pays the gas. Then every such taker's odds-record is read back and
// synced if the write was skipped. Body: { batch?: number (bets per transaction, default 10), dryRun?: boolean }.

const BACKFILL_GAS_PER_BET = 700_000n; // a first odds-record write on Sepolia is ~157k (EIP-8037); room for long names
const SYNC_GAS = 1_000_000n;

export async function adminBackfillTakers(req: Request, env: Env): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  if (env.DATA !== 'live') return error(409, 'live only');
  if (!SEPOLIA.previousHook) return error(409, 'deployments/sepolia.json has no takerRecords contracts yet (D84)');
  const body = (await req.json().catch(() => ({}))) as { batch?: unknown; dryRun?: unknown };
  const batch = typeof body.batch === 'number' && body.batch > 0 ? Math.min(40, Math.floor(body.batch)) : 10;
  const pc = publicClient(env);
  const head = await pc.getBlockNumber();
  const ids = new Set<bigint>();
  for (let from = SEPOLIA.contractsBlock; from <= head; from += 10_000n) {
    const to = from + 9_999n < head ? from + 9_999n : head;
    const logs = parseEventLogs({ abi: oddsBookAbi, logs: await pc.getLogs({ address: SEPOLIA.oddsBook, fromBlock: from, toBlock: to }) });
    for (const l of logs) if (l.eventName === 'BetSettled' || l.eventName === 'BetRefunded') ids.add((l.args as { betId: bigint }).betId);
  }
  const all = [...ids].sort((a, b) => (a < b ? -1 : 1));
  const counted = await pc.multicall({
    contracts: all.map((id) => ({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'takerCounted', args: [id] }) as const),
    allowFailure: false,
  });
  const todo = all.filter((_, i) => !counted[i]);
  const bets = await pc.multicall({ contracts: todo.map((id) => ({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [id] }) as const), allowFailure: false });
  const takers = [...new Map(bets.map((b) => [(b as { taker: Hex }).taker.toLowerCase(), (b as { taker: Hex }).taker])).values()];
  if (body.dryRun === true) return json({ settled: all.length, toBackfill: todo.map(String), takers });

  const txs: Hex[] = [];
  const relayer = relayerAccount(env);
  for (let i = 0; i < todo.length; i += batch) {
    const part = todo.slice(i, i + batch);
    const sent = await sendCalls(env, relayer, [
      {
        to: SEPOLIA.ensRecordHook,
        data: encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'backfillTakers', args: [part] }),
        label: `backfill-takers(${part.length})`,
        minGas: (BACKFILL_GAS_PER_BET * BigInt(part.length) + 300_000n).toString(),
      },
    ]);
    txs.push(...sent.map((t) => t.hash));
  }

  // Read every backfilled taker's record back; sync any that a skipped write left behind.
  const synced: Array<{ account: Hex; tx: Hex }> = [];
  const unlinked: Hex[] = [];
  for (const account of takers) {
    const [resolver, dns] = await pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'linkOf', args: [account] });
    if (zeroAddress(resolver)) {
      unlinked.push(account);
      continue;
    }
    const name = dnsDecode(dns);
    const [want, have] = await Promise.all([
      pc.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'recordText', args: [account] }),
      readOddsRecord(env, name),
    ]);
    if (want === have) continue;
    const [tx] = await sendCalls(env, relayer, [
      { to: SEPOLIA.ensRecordHook, data: encodeFunctionData({ abi: ensRecordHookAbi, functionName: 'sync', args: [account] }), label: `sync:${name}`, minGas: SYNC_GAS.toString() },
    ]);
    synced.push({ account, tx: tx!.hash });
  }
  return json({ settled: all.length, backfilled: todo.map(String), txs, takers: takers.length, synced, unlinked });
}

function dnsDecode(hex: Hex): string {
  const bytes = hexToBytes(hex);
  const out: string[] = [];
  for (let i = 0; i < bytes.length && bytes[i] !== 0; i += bytes[i]! + 1) out.push(new TextDecoder().decode(bytes.slice(i + 1, i + 1 + bytes[i]!)));
  return out.join('.');
}

async function readOddsRecord(env: Env, name: string): Promise<string | null> {
  const textAbi = parseAbi(['function text(bytes32 node, string key) view returns (string)']);
  const urAbi = parseAbi(['function resolve(bytes name, bytes data) view returns (bytes, address)']);
  try {
    const [raw] = await publicClient(env).readContract({
      address: SEPOLIA.universalResolver,
      abi: urAbi,
      functionName: 'resolve',
      args: [dnsEncode(name), encodeFunctionData({ abi: textAbi, functionName: 'text', args: [namehash(name), 'odds-record'] })],
    });
    return decodeFunctionResult({ abi: textAbi, functionName: 'text', data: raw });
  } catch {
    return null;
  }
}
