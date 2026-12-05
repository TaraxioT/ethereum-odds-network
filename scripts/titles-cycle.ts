// One full title cycle on Sepolia, on the ten-minute title sol-sprint.title.odds-zzcvgh.eth (OddsBook v2 + Titles):
//
//   A. won       maya offers "SOL above $1 at the deadline" (an open offer); leo takes; maya wins and, the title
//                being vacant, claims it.
//   B. defended  leo calls maya out on "SOL above $1,000,000", flagged as a title match; maya takes and wins:
//                defence 1. The callout also writes marked-by = maya on leo's own name.
//   C. crowned   the same again: defence 2 reaches the title's crownAt (2), so maya enters the Hall as
//                sol-sprint-<n>.hall.odds-zzcvgh.eth, a name that never expires.
//   D. lapsed    nobody defends: at the lease end the ENS name stops resolving; Titles.vacate records it.
//
// Reads .env (AGENT_MNEMONIC, SEPOLIA_RPC_URL, PYTH_API_KEY). Never prints keys or the RPC URL.
// Run: npx tsx scripts/titles-cycle.ts [--skip-lapse]

import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, decodeEventLog, encodeFunctionData, http, keccak256, toBytes, type Hex, type PublicClient } from 'viem';
import { mnemonicToAccount, privateKeyToAccount, type Account } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { erc20Abi, ensRecordHookAbi, oddsBookAbi, titlesAbi } from '../core/abi';
import { AtTimeKind, SEPOLIA, encodeAtTime, encodeProof, price18 } from '../core/chain';
import { feedByLabel } from '../core/feeds';
import { readText } from '../worker/keeper/ens';
import { HermesClient } from '../worker/keeper/hermes';

function loadEnv(path = '.env'): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (m) out[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
    }
  } catch {
    /* fall back to process.env */
  }
  return { ...out, ...(process.env as Record<string, string>) };
}

const env = loadEnv();
for (const k of ['AGENT_MNEMONIC', 'SEPOLIA_RPC_URL', 'PYTH_API_KEY']) if (!env[k]) throw new Error(`${k} missing from .env`);
const skipLapse = process.argv.includes('--skip-lapse');

const USDC = 1_000_000n;
const STAKE = USDC / 2n;
const TITLE = 'sol-sprint';
const TITLE_ID = keccak256(toBytes(TITLE));
const TITLE_NAME = `${TITLE}.${SEPOLIA.titleParent}`;
const SOL = feedByLabel('SOL')!.id;
const ETHERSCAN = 'https://sepolia.etherscan.io/tx/';

const transport = http(env.SEPOLIA_RPC_URL, { timeout: 30_000 });
const pub = createPublicClient({ chain: sepolia, transport }) as PublicClient;
const maya = mnemonicToAccount(env.AGENT_MNEMONIC!, { addressIndex: 1001 });
const leo = mnemonicToAccount(env.AGENT_MNEMONIC!, { addressIndex: 1002 });
const hermes = new HermesClient({ apiKey: env.PYTH_API_KEY });
const txs: Array<{ step: string; hash: Hex; gasUsed: bigint }> = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = async () => Number((await pub.getBlock()).timestamp);
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function send(step: string, account: Account, to: Hex, data: Hex): Promise<Hex> {
  const wallet = createWalletClient({ account, chain: sepolia, transport });
  for (let attempt = 1; ; attempt++) {
    try {
      // The node's estimate follows Sepolia's own gas rules (EIP-8037); +20% as the keeper does.
      const est = await pub.estimateGas({ account, to, data });
      const hash = await wallet.sendTransaction({ to, data, gas: (est * 120n) / 100n, chain: sepolia });
      const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
      if (r.status !== 'success') throw new Error(`${step} reverted: ${hash}`);
      txs.push({ step, hash, gasUsed: r.gasUsed });
      log(`${step}: ${ETHERSCAN}${hash} (gas ${r.gasUsed})`);
      return hash;
    } catch (err) {
      if (attempt < 4 && /nonce|replacement|underpriced|already known/i.test(String(err))) {
        await sleep(attempt * 3000);
        continue;
      }
      throw err;
    }
  }
}

async function approve(account: Account) {
  const allowance = await pub.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'allowance', args: [account.address, SEPOLIA.oddsBook] });
  if (allowance >= 10n * USDC) return;
  await send(`approve ${account.address.slice(0, 8)}`, account, SEPOLIA.usdc, encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [SEPOLIA.oddsBook, 1_000n * USDC] }));
}

function offerInput(level: bigint, deadline: bigint, expiresAt: bigint, challengeTo: Hex) {
  return {
    source: SEPOLIA.atTimeSource,
    params: encodeAtTime('SOL', AtTimeKind.Above, level),
    offererStake: STAKE,
    takerStake: STAKE,
    expiresAt,
    deadline,
    duration: 0n,
    challengeTo,
  };
}

async function idFrom(hash: Hex, event: 'OfferPosted' | 'OfferTaken'): Promise<bigint> {
  const r = await pub.getTransactionReceipt({ hash });
  for (const l of r.logs) {
    if (l.address.toLowerCase() !== SEPOLIA.oddsBook.toLowerCase()) continue;
    try {
      const ev = decodeEventLog({ abi: oddsBookAbi, topics: l.topics as [Hex, ...Hex[]], data: l.data });
      if (ev.eventName === event) return event === 'OfferPosted' ? (ev.args as { offerId: bigint }).offerId : (ev.args as { betId: bigint }).betId;
    } catch {
      /* other event */
    }
  }
  throw new Error(`no ${event} in ${hash}`);
}

/** Post (open or directed) and take one bet; returns its id and deadline. */
async function makeBet(step: string, offerer: Account, taker: Account, level: bigint, deadlineIn: number, titleMatch: boolean) {
  const t = BigInt(await now());
  const deadline = t + BigInt(deadlineIn);
  // Take window: wide enough for a slow block (a post that mines after expiresAt reverts BadTimes);
  // the book needs deadline > expiresAt + START_DELAY (15 s).
  const expiresAt = t + BigInt(deadlineIn) - 30n;
  const data = titleMatch
    ? encodeFunctionData({ abi: oddsBookAbi, functionName: 'postDirectedOffer', args: [offerInput(level, deadline, expiresAt, taker.address), 0n, TITLE_ID] })
    : encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [offerInput(level, deadline, expiresAt, '0x0000000000000000000000000000000000000000')] });
  const offerId = await idFrom(await send(`${step}: post`, offerer, SEPOLIA.oddsBook, data), 'OfferPosted');
  const betId = await idFrom(await send(`${step}: take`, taker, SEPOLIA.oddsBook, encodeFunctionData({ abi: oddsBookAbi, functionName: 'take', args: [offerId, STAKE] })), 'OfferTaken');
  return { betId, deadline: Number(deadline) };
}

async function settle(step: string, bet: { betId: bigint; deadline: number }) {
  while ((await now()) <= bet.deadline) await sleep(4_000);
  let update;
  for (let i = 0; ; i++) {
    try {
      update = await hermes.updateAt([SOL], bet.deadline);
      break;
    } catch (err) {
      if (i > 20) throw err;
      await sleep(3_000);
    }
  }
  const proof = encodeProof([], update.data);
  await send(`${step}: settle`, maya, SEPOLIA.oddsBook, encodeFunctionData({ abi: oddsBookAbi, functionName: 'settle', args: [bet.betId, proof] }));
}

async function ensView(label: string) {
  const name = label;
  const rd = (k: string) => readText(pub as never, name, k).catch(() => null);
  return { name, holder: await rd('holder'), defences: await rd('defences') };
}

async function main() {
  // --bets <A>,<B>: resume with bets already made (posted and taken) by an earlier run.
  const resume = process.argv.includes('--bets') ? process.argv[process.argv.indexOf('--bets') + 1]!.split(',').map((x) => BigInt(x)) : [];
  const known = async (betId: bigint) => ({ betId, deadline: Number((await pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [betId] })).deadline) });
  const status = await pub.readContract({ address: SEPOLIA.titles, abi: titlesAbi, functionName: 'status', args: [TITLE_ID] });
  log(`${TITLE_NAME} before: holder ${status[0]}, expiry ${status[1]}, held ${status[2]}`);
  if (status[2] && resume.length === 0) throw new Error(`${TITLE_NAME} is held; wait for it to lapse first`);
  await approve(maya);
  await approve(leo);

  // Three bets, deadlines staggered so they settle in order: claim, defence, defence.
  const a = resume[0] !== undefined ? await known(resume[0]) : await makeBet('A won', maya, leo, price18(1), 150, false);
  const b = resume[1] !== undefined ? await known(resume[1]) : await makeBet('B defended', leo, maya, price18(1_000_000), 180, true);
  const c = resume[2] !== undefined ? await known(resume[2]) : await makeBet('C crowned', leo, maya, price18(1_000_000), 210, true);

  if (resume.length < 1 || (await pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [a.betId] })).status === 1) await settle('A won', a);
  log('after A:', await ensView(TITLE_NAME));
  await settle('B defended', b);
  log('after B:', await ensView(TITLE_NAME), 'leo marked-by:', await readText(pub as never, 'leo.odds-zzcvgh.eth', 'marked-by').catch(() => null));
  await settle('C crowned', c);
  log('after C:', await ensView(TITLE_NAME));

  const t = await pub.readContract({ address: SEPOLIA.titles, abi: titlesAbi, functionName: 'getTitle', args: [TITLE_ID] });
  const hall = `${TITLE}-${t.champions}.${SEPOLIA.hallParent}`;
  log('hall:', hall, {
    holder: await readText(pub as never, hall, 'holder').catch(() => null),
    citation: await readText(pub as never, hall, 'citation').catch(() => null),
  });

  if (!skipLapse) {
    const [, expiry] = await pub.readContract({ address: SEPOLIA.titles, abi: titlesAbi, functionName: 'status', args: [TITLE_ID] });
    log(`waiting for the lease to lapse at ${new Date(Number(expiry) * 1000).toISOString()}`);
    while ((await now()) < Number(expiry)) await sleep(10_000);
    log('after lapse, before vacate:', await ensView(TITLE_NAME));
    await send('D lapsed: vacate', maya, SEPOLIA.titles, encodeFunctionData({ abi: titlesAbi, functionName: 'vacate', args: [TITLE_ID] }));
    const s2 = await pub.readContract({ address: SEPOLIA.titles, abi: titlesAbi, functionName: 'status', args: [TITLE_ID] });
    log(`${TITLE_NAME} after: holder ${s2[0]}, held ${s2[2]}; through the Universal Resolver:`, await ensView(TITLE_NAME));
  }

  const rec = await pub.readContract({ address: SEPOLIA.ensRecordHook, abi: ensRecordHookAbi, functionName: 'recordText', args: [maya.address] });
  log('maya odds-record (hook):', rec);
  console.log('\nTRANSACTIONS');
  for (const x of txs) console.log(`${x.step}\t${x.hash}\t${x.gasUsed}`);
}

void privateKeyToAccount;
main().catch((err) => {
  console.error(String(err).split('\n').slice(0, 4).join('\n'));
  process.exit(1);
});
