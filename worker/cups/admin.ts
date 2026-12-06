// D79, the network's side of the Cups contract (DATA=live, Bearer ADMIN_TOKEN). The relayer owns Cups (as it owns
// the record hook): it keeps the house set, admits entrants, and links each cup to its ENS name.
//
// POST /admin/cups/launch   the first cup, end to end, every step resumable:
//   1. house    the house set on Cups: the desk agent and every name below it (departments, workers)
//   2. launch   the launcher's wallet (default the desk agent) approves USDC and calls Cups.launch: the bounty is
//               in escrow from here on. Pass `cupId` to resume after this step.
//   3. cup      cup.<parent> itself (once): its own resolver (class Cups), registered to the relayer, roles revoked
//   4. name     <label>.cup.<parent>: its own resolver (addr = Cups, class Cup, title, cup-id), Cups gets the setter
//               roles for bounty, rules, ends and winner, registered in cup.<parent>'s subregistry
//   5. link     Cups.linkName: Cups writes bounty, rules and ends
//   6. revoke   the relayer gives up every role on the cup's resolver (D63): only Cups can write those four
//               records from now on, and nobody can change the rest
// POST /admin/cups/house    re-sync the house set (after workers are born)
// POST /admin/cups/admit    {cupId, accounts}: entrants who passed the entry rules (checked off chain)
// POST /admin/cups/settle   claim for whoever qualifies (claimFor pays the winner), refund what is due

import { encodeFunctionData, keccak256, parseEventLogs, parseUnits, toBytes } from 'viem';
import { cupsAbi, erc20Abi } from '../../core/abi';
import { SEPOLIA, dnsEncode } from '../../core/chain';
import type { CupRule } from '../../core/cup';
import type { Hex } from '../../core/types';
import { LIVE_LOG_NAME } from '../durable/event-log';
import { publicClient, relayerAccount } from '../live/clients';
import { sendCalls } from '../live/tx';
import { fullName, resolverAbi, revokeRelayerRoles, runStep, type IssueState } from '../names/issue';
import { agentWallet, sendFrom } from '../wallets';
import { readCups } from './live';
import { CLAIM_GRACE_MS, claimIds, CupState, cupTitle, RULES } from './model';

/** The four records only Cups writes on a cup's name. */
export const CUP_KEYS = ['bounty', 'rules', 'ends', 'winner'] as const;
const ROLE_SET_TEXT = 16n;
const DAY = 24 * 60 * 60_000;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export interface LaunchRequest {
  /** The cup's label under cup.<parent> (default "agentic-markets"). */
  label?: string;
  /** Dollars (default "20"). */
  bounty?: string;
  winsNeeded?: number;
  rule?: CupRule;
  distinctOpponents?: boolean;
  verifiedOnly?: boolean;
  /** Milliseconds; default now. */
  startsAt?: number;
  /** Milliseconds; default seven days after the start. */
  endsAt?: number;
  /** The fleet label whose wallet puts up the bounty (default "agent", the desk agent). */
  from?: string;
  /** Resume: the cup is already launched. */
  cupId?: string;
}

export interface Step {
  step: string;
  txs: Hex[];
  note?: string;
}

function cupsAddress(): Hex {
  if (!SEPOLIA.cups) throw new Error('Cups is not deployed: set cups.contract in deployments/sepolia.json');
  return SEPOLIA.cups;
}

async function relayerOwnsCups(env: Env): Promise<void> {
  const owner = await publicClient(env).readContract({ address: cupsAddress(), abi: cupsAbi, functionName: 'owner' });
  if (!same(owner, relayerAccount(env).address)) throw new Error(`Cups is owned by ${owner}, not the relayer: hand it over first`);
}

const relayerSend = async (env: Env, to: Hex, data: Hex, label: string): Promise<Hex[]> =>
  (await sendCalls(env, relayerAccount(env), [{ to, data, label }])).map((t) => t.hash);

/** The house: the desk agent and every name below it (departments and workers), from the live read model. */
export async function houseAccounts(env: Env): Promise<Hex[]> {
  const r = await env.EVENT_LOG.getByName(LIVE_LOG_NAME).liveAgentNames();
  if (!r.ok) throw new Error(`agent names: ${r.error}`);
  const desk = `agent.${SEPOLIA.ensParent}`;
  return r.value.filter((a) => a.name === desk || a.name.endsWith(`.${desk}`)).map((a) => a.address as Hex);
}

/** Put every house account missing from the Cups house set into it (one transaction). */
export async function syncHouse(env: Env, accounts?: Hex[]): Promise<Step> {
  const cups = cupsAddress();
  const want = accounts ?? (await houseAccounts(env));
  if (want.length === 0) return { step: 'house', txs: [], note: 'no house accounts known yet' };
  const flags = await publicClient(env).multicall({
    allowFailure: false,
    contracts: want.map((a) => ({ address: cups, abi: cupsAbi, functionName: 'isHouse', args: [a] }) as const),
  });
  const missing = want.filter((_, i) => flags[i] !== true);
  if (missing.length === 0) return { step: 'house', txs: [], note: `${want.length} already set` };
  const txs = await relayerSend(env, cups, encodeFunctionData({ abi: cupsAbi, functionName: 'setHouse', args: [missing, true] }), `cups:house(${missing.length})`);
  return { step: 'house', txs, note: `${missing.length} added` };
}

/** Steps 3–6 for one cup: its namespace, its name with Cups' setter roles, the link, and the relayer's exit. */
async function nameCup(env: Env, cupId: bigint, label: string, launcherName: string): Promise<Step[]> {
  const pc = publicClient(env);
  const cups = cupsAddress();
  const relayer = relayerAccount(env).address;
  const steps: Step[] = [];

  // 3. cup.<parent>: a namespace the relayer holds; its records are fixed once the relayer leaves.
  const ns: IssueState = { label: 'cup', address: cups, holder: relayer, className: 'Cups', texts: { description: 'Cups: championships with a USDC bounty in escrow. Odds Desk.' } };
  for (const step of ['resolver', 'register', 'revoke'] as const) steps.push({ step: `cup:${step}`, txs: (await runStep(env, step, ns)).txs });

  // 4. <label>.cup.<parent>
  const stored = `${label}.cup`;
  const name = fullName(stored);
  const dns = dnsEncode(name);
  const s: IssueState = {
    label: stored,
    address: cups,
    holder: relayer,
    className: 'Cup',
    texts: { title: cupTitle(name), 'cup-id': cupId.toString(), launcher: launcherName, description: `${cupTitle(name)}: a USDC bounty in escrow on the Cups contract. Odds Desk.` },
  };
  const deployed = await runStep(env, 'resolver', s);
  const resolver = deployed.resolver;
  if (!resolver) throw new Error(`${name}: no resolver`);
  steps.push({ step: 'name:resolver', txs: deployed.txs });
  const have = await Promise.all(CUP_KEYS.map((key) => pc.readContract({ address: resolver, abi: resolverAbi, functionName: 'roles', args: [BigInt(keccak256(toBytes(key))), cups] })));
  const missing = CUP_KEYS.filter((_, i) => (have[i]! & ROLE_SET_TEXT) === 0n);
  if (missing.length) {
    const grants = missing.map((key) =>
      encodeFunctionData({ abi: resolverAbi, functionName: 'grantSetterRoles', args: [encodeFunctionData({ abi: resolverAbi, functionName: 'setText', args: [dns, key, ''] }), cups] }),
    );
    steps.push({ step: 'name:roles', txs: await relayerSend(env, resolver, encodeFunctionData({ abi: resolverAbi, functionName: 'multicall', args: [grants] }), `${stored}:cups-roles`) });
  }
  steps.push({ step: 'name:register', txs: (await runStep(env, 'register', { ...s, resolver })).txs });

  // 5. Cups writes bounty, rules and ends itself.
  const cup = await pc.readContract({ address: cups, abi: cupsAbi, functionName: 'getCup', args: [cupId] });
  if (/^0x0{40}$/i.test(cup.resolver)) {
    steps.push({ step: 'link', txs: await relayerSend(env, cups, encodeFunctionData({ abi: cupsAbi, functionName: 'linkName', args: [cupId, resolver, dns] }), `${stored}:link`) });
  } else if (!same(cup.resolver, resolver)) {
    throw new Error(`cup ${cupId} is already linked to ${cup.resolver}`);
  }

  // 6. D63: the relayer leaves; `scripts/check.ts`-style readers can confirm with roles(0, relayer) == 0.
  steps.push({ step: 'revoke', txs: await revokeRelayerRoles(env, resolver, stored) });
  return steps;
}

/** POST /admin/cups/launch */
export async function launchCup(env: Env, req: LaunchRequest): Promise<{ cupId: string; name: string; steps: Step[] }> {
  const cups = cupsAddress();
  await relayerOwnsCups(env);
  const label = req.label ?? 'agentic-markets';
  if (!/^[a-z0-9-]{1,63}$/.test(label)) throw new Error('label: lower-case letters, digits and hyphens');
  const rule = req.rule ?? 'house-offers';
  if (!RULES.includes(rule)) throw new Error(`rule: one of ${RULES.join(', ')}`);
  const steps: Step[] = [];
  const from = req.from ?? 'agent';
  const launcherName = from === 'agent' ? `agent.${SEPOLIA.ensParent}` : fullName(from);

  // 1. The house set, so wins against house offers count from the first block.
  steps.push(await syncHouse(env));

  // 2. Escrow the bounty.
  let cupId: bigint;
  if (req.cupId) {
    cupId = BigInt(req.cupId);
  } else {
    const bounty = parseUnits(req.bounty ?? '20', 6);
    const now = Date.now();
    const startsAt = req.startsAt ?? 0;
    const endsAt = req.endsAt ?? (startsAt || now) + 7 * DAY;
    const terms = {
      bounty,
      rule: RULES.indexOf(rule),
      winsNeeded: req.winsNeeded ?? 3,
      distinctOpponents: req.distinctOpponents ?? true,
      verifiedOnly: req.verifiedOnly ?? true,
      startsAt: BigInt(Math.floor(startsAt / 1000)),
      endsAt: BigInt(Math.floor(endsAt / 1000)),
    };
    const wallet = await agentWallet(env, from);
    const sent = await sendFrom(env, wallet, [
      { to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [cups, bounty] }), label: 'cups:approve' },
      { to: cups, data: encodeFunctionData({ abi: cupsAbi, functionName: 'launch', args: [terms] }), label: 'cups:launch' },
    ]);
    const hash = sent.at(-1)!.hash;
    const receipt = await publicClient(env).getTransactionReceipt({ hash });
    const launched = parseEventLogs({ abi: cupsAbi, logs: receipt.logs, eventName: 'CupLaunched' }).find((l) => same(l.address, cups));
    if (!launched) throw new Error(`launch ${hash}: no CupLaunched log`);
    cupId = launched.args.cupId;
    steps.push({ step: 'launch', txs: [hash], note: `cup ${cupId}` });
  }

  steps.push(...(await nameCup(env, cupId, label, launcherName)));
  return { cupId: cupId.toString(), name: fullName(`${label}.cup`), steps };
}

/** POST /admin/cups/admit */
export async function admit(env: Env, cupId: string, accounts: Hex[], ok = true): Promise<Step> {
  await relayerOwnsCups(env);
  const txs = await relayerSend(env, cupsAddress(), encodeFunctionData({ abi: cupsAbi, functionName: 'admit', args: [BigInt(cupId), accounts, ok] }), `cups:admit(${accounts.length})`);
  return { step: 'admit', txs };
}

/**
 * POST /admin/cups/settle: for each live cup, claim for the first entrant whose standing reaches the wins needed
 * (`check` first, so a bet the read model got wrong costs no gas), and refund cups past their claim grace.
 */
export async function settleCups(env: Env, now = Date.now()): Promise<Step[]> {
  const cups = cupsAddress();
  const pc = publicClient(env);
  const out: Step[] = [];
  for (const { chain, standings } of await readCups(env, now)) {
    if (chain.status !== CupState.Live) continue;
    if (now > chain.endsAt * 1000 + CLAIM_GRACE_MS) {
      out.push({ step: `refund:${chain.id}`, txs: await relayerSend(env, cups, encodeFunctionData({ abi: cupsAbi, functionName: 'refund', args: [chain.id] }), `cups:refund:${chain.id}`) });
      continue;
    }
    const top = standings.find((s) => s.wins >= chain.winsNeeded);
    if (!top) continue;
    const ids = claimIds(top.betIds);
    const reason = await pc.readContract({ address: cups, abi: cupsAbi, functionName: 'check', args: [chain.id, top.address as Hex, ids] });
    if (reason !== '0x00000000') {
      out.push({ step: `claim:${chain.id}`, txs: [], note: `${top.name} does not qualify on chain yet (${reason})` });
      continue;
    }
    out.push({
      step: `claim:${chain.id}`,
      txs: await relayerSend(env, cups, encodeFunctionData({ abi: cupsAbi, functionName: 'claimFor', args: [chain.id, top.address as Hex, ids] }), `cups:claim:${chain.id}`),
      note: `paid ${top.name}`,
    });
  }
  return out;
}
