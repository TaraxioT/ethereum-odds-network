// The whole money loop on Sepolia with the test users' Privy server wallets (test-1..3, gas
// sponsored, decision D50), settled by the running keeper.
//   maya (1001) offers, leo (1002) takes, priya (1003) side-bets.
// Steps: post a 1 vs 1 USDC "ETH above <current price>" offer (deadline ~2.75 min, expiry ~2 min) ->
// take -> side bet 0.5 -> wait -> the KEEPER settles (this script never calls settle) -> claim ->
// odds-record read back through the Universal Resolver changed -> escrow for these bets is zero and
// USDC.balanceOf(OddsBook) equals what the open items should hold.
//
// Usage: pnpm smoke [--base-url http://localhost:8787]
// Reads .env or ENV_FILE (PRIVY_APP_ID or APP_ID, PRIVY_APP_SECRET or APP_SECRECT, PRIVY_AUTHORIZATION_KEY,
// SEPOLIA_RPC_URL, PYTH_API_KEY, ADMIN_TOKEN). The wallets must exist: sign in once with
// /dev/login?as=1, 2 and 3. Exits non-zero on any mismatch.

import { readFileSync } from 'node:fs';
import {
  createPublicClient,
  encodeFunctionData,
  formatUnits,
  http,
  parseEventLogs,
  type Hex,
  type PublicClient,
} from 'viem';
import { sepolia } from 'viem/chains';
import { erc20Abi, oddsBookAbi } from '../core/abi';
import { AtTimeKind, SEPOLIA, encodeAtTime } from '../core/chain';
import { feedByLabel } from '../core/feeds';
import { linkedName, readText } from '../worker/keeper/ens';
import { HermesClient } from '../worker/keeper/hermes';
import { findByExternalId, sponsoredSend, type ServerWallet } from '../worker/wallets/send';

// ------------------------------------------------------------------ setup

function loadEnv(path = process.env.ENV_FILE ?? '.env'): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (m) out[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
    }
  } catch {
    // no .env: fall back to process.env
  }
  return { ...out, ...(process.env as Record<string, string>) };
}

const argv = process.argv.slice(2);
const baseUrl = argv.includes('--base-url') ? argv[argv.indexOf('--base-url') + 1]! : 'http://localhost:8787';
const env = loadEnv();
env.PRIVY_APP_ID ??= env.APP_ID!;
env.PRIVY_APP_SECRET ??= env.APP_SECRECT!;
for (const k of ['PRIVY_APP_ID', 'PRIVY_APP_SECRET', 'PRIVY_AUTHORIZATION_KEY', 'SEPOLIA_RPC_URL', 'PYTH_API_KEY', 'ADMIN_TOKEN']) {
  if (!env[k]) throw new Error(`${k} missing from .env`);
}

const USDC = 1_000_000n;
const ETHERSCAN = 'https://sepolia.etherscan.io/tx/';
const STAKE = 1n * USDC;
const SIDE = USDC / 2n;
const transport = http(env.SEPOLIA_RPC_URL, { timeout: 20_000 });
const pub = createPublicClient({ chain: sepolia, transport }) as PublicClient;
const creds = { PRIVY_APP_ID: env.PRIVY_APP_ID!, PRIVY_APP_SECRET: env.PRIVY_APP_SECRET!, PRIVY_AUTHORIZATION_KEY: env.PRIVY_AUTHORIZATION_KEY! };
// sponsoredSend reads only these (plus SEPOLIA_RPC_URL for its public client).
const sendEnv = { ...creds, SEPOLIA_RPC_URL: env.SEPOLIA_RPC_URL! };
async function testWallet(n: number): Promise<ServerWallet> {
  const w = await findByExternalId(creds, `test-${n}`);
  if (!w) throw new Error(`no Privy wallet test-${n}: open /dev/login?as=${n} once first`);
  return { label: `test-${n}`, walletId: w.id, address: w.address, kind: 'test-user' };
}
const [maya, leo, priya] = await Promise.all([testWallet(1), testWallet(2), testWallet(3)]);
const who = new Map<string, string>([
  [maya.address.toLowerCase(), 'maya'],
  [leo.address.toLowerCase(), 'leo'],
  [priya.address.toLowerCase(), 'priya'],
]);

const t0 = Date.now();
const stamp = () => `[${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s]`;
const log = (msg: string) => console.log(`${stamp()} ${msg}`);
const failures: string[] = [];
function check(ok: boolean, msg: string): void {
  log(`${ok ? 'PASS' : 'FAIL'} ${msg}`);
  if (!ok) failures.push(msg);
}
function die(msg: string): never {
  log(`FAIL ${msg}`);
  console.log(`\nSMOKE FAILED: ${msg}`);
  process.exit(1);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const usd = (u: bigint) => `${formatUnits(u, 6)} USDC`;

/** One sponsored send from a test user's Privy wallet; the receipt of the bundler's transaction. */
async function send(
  account: ServerWallet,
  label: string,
  call: { address: Hex; abi: typeof oddsBookAbi | typeof erc20Abi; functionName: string; args: readonly unknown[] },
) {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = encodeFunctionData({ abi: call.abi as any, functionName: call.functionName, args: call.args as any });
    const [sent] = await sponsoredSend(sendEnv, account, [{ to: call.address, data, label }]);
    const receipt = await pub.getTransactionReceipt({ hash: sent!.hash });
    log(`tx  ${label.padEnd(28)} ${ETHERSCAN}${sent!.hash}  gas ${receipt.gasUsed} (sponsored)`);
    return receipt;
  } catch (err) {
    die(`${label}: ${String(err instanceof Error ? err.message : err).split('\n')[0]}`);
  }
}

async function ensureAllowance(account: ServerWallet, name: string, amount: bigint): Promise<void> {
  const allowance = await pub.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'allowance', args: [account.address, SEPOLIA.oddsBook] });
  if (allowance >= amount) {
    log(`    ${name} allowance ${allowance > 2n ** 128n ? 'unlimited' : usd(allowance)} already covers ${usd(amount)}`);
    return;
  }
  await send(account, `${name}: approve ${usd(amount)}`, { address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'approve', args: [SEPOLIA.oddsBook, amount] });
}

const usdcOf = (a: Hex) => pub.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [a] });
const getBet = (id: bigint) => pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [id] });
const getOffer = (id: bigint) => pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [id] });

type AdminStatus = {
  data: string;
  keeper: { enabled: boolean; address: Hex | null; attempts: Array<{ betId: string; action: string; ok: boolean; txHash?: Hex; error?: string }> };
  settlements: Array<{ betId: string; outcome: string; txHash: Hex; recordAfter: string | null; byKeeper: boolean }>;
};

async function adminStatus(): Promise<AdminStatus> {
  const res = await fetch(new URL('/admin/status', baseUrl), { headers: { authorization: `Bearer ${env.ADMIN_TOKEN}` } }).catch((e: unknown) =>
    die(`keeper Worker not reachable at ${baseUrl}: ${String(e)}`),
  );
  if (res.status !== 200) die(`/admin/status answered ${res.status}`);
  return (await res.json()) as AdminStatus;
}

// ------------------------------------------------------------------- run

console.log(`Smoke test: Sepolia OddsBook ${SEPOLIA.oddsBook}, keeper at ${baseUrl}`);
console.log(`  offerer maya ${maya.address}\n  taker   leo  ${leo.address}\n  side    priya ${priya.address}\n`);

// 0. The keeper is running live (this also pokes its alarm).
const status0 = await adminStatus();
check(status0.data === 'live' && status0.keeper.enabled, `keeper is live (DATA=${status0.data})`);
const keeperAddress = status0.keeper.address;
if (!keeperAddress) die('keeper has no relayer address');
log(`    keeper relayer ${keeperAddress}`);

const mayaName = await linkedName(pub, maya.address);
if (!mayaName) die('maya is not linked to an ENS name in the record hook');
const recordBefore = await readText(pub, mayaName, 'odds-record');
log(`    ${mayaName} odds-record before: ${JSON.stringify(recordBefore)}`);
const bal0 = { maya: await usdcOf(maya.address), leo: await usdcOf(leo.address), priya: await usdcOf(priya.address) };
log(`    balances: maya ${usd(bal0.maya)}, leo ${usd(bal0.leo)}, priya ${usd(bal0.priya)}`);
if (bal0.maya < STAKE || bal0.leo < STAKE || bal0.priya < SIDE) die('a test wallet is short of USDC');

// 1. Post: "ETH above <now> at the deadline", 1 vs 1 USDC: a real coin flip.
const ethFeed = feedByLabel('ETH')!;
const hermes = new HermesClient({ apiKey: env.PYTH_API_KEY });
const latest = await hermes.latest([ethFeed.id]);
const line = (latest.points[0]!.wad / 10n ** 16n) * 10n ** 16n; // whole cents
log(`1.  ETH/USD now ${formatUnits(line, 18)} (Hermes publish_time ${latest.points[0]!.publishTime}); line = that price`);
await ensureAllowance(maya, 'maya', STAKE);
const block = await pub.getBlock();
const now = BigInt(Math.max(Math.floor(Date.now() / 1000), Number(block.timestamp)));
const expiresAt = now + 125n;
const deadline = now + 165n;
const posted = await send(maya, 'maya: postOffer', {
  address: SEPOLIA.oddsBook,
  abi: oddsBookAbi,
  functionName: 'postOffer',
  args: [
    {
      source: SEPOLIA.atTimeSource,
      params: encodeAtTime('ETH', AtTimeKind.Above, line),
      offererStake: STAKE,
      takerStake: STAKE,
      expiresAt,
      deadline,
      duration: 0n,
      // Directed at leo: live agents and people take open offers within a block.
      challengeTo: leo.address,
    },
  ],
});
const offerId = parseEventLogs({ abi: oddsBookAbi, logs: posted.logs, eventName: 'OfferPosted' })[0]!.args.offerId;
log(`    offer ${offerId}: maya says ETH > ${formatUnits(line, 18)} at ${new Date(Number(deadline) * 1000).toISOString()} (expires ${new Date(Number(expiresAt) * 1000).toISOString()})`);

// 2. Take.
await ensureAllowance(leo, 'leo', STAKE);
const taken = await send(leo, 'leo: take', { address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'take', args: [offerId, STAKE] });
const takenEv = parseEventLogs({ abi: oddsBookAbi, logs: taken.logs, eventName: 'OfferTaken' })[0]!.args;
const betId = takenEv.betId;
log(`2.  bet ${betId}: startAt ${takenEv.startAt}, deadline ${takenEv.deadline}, side bets close ${takenEv.sideCloseAt}`);

// 3. Side bet on the offerer's side.
await ensureAllowance(priya, 'priya', SIDE);
await send(priya, 'priya: sideBet yes 0.5', { address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'sideBet', args: [betId, true, SIDE] });
log(`3.  priya backs maya with ${usd(SIDE)}`);

// 4. Wait for the deadline.
const deadlineMs = Number(takenEv.deadline) * 1000;
log(`4.  waiting ${Math.max(0, Math.round((deadlineMs - Date.now()) / 1000))} s for the deadline`);
while (Date.now() < deadlineMs) await sleep(Math.min(30_000, deadlineMs - Date.now()));

// 5. The keeper settles it (never this script).
log(`5.  waiting for the keeper to settle bet ${betId} (timeout deadline + 5 min)`);
const timeoutAt = deadlineMs + 5 * 60_000;
let bet = await getBet(betId);
while (bet.status === 1 && Date.now() < timeoutAt) {
  await sleep(5_000);
  bet = await getBet(betId);
}
if (bet.status === 1) {
  const s = await adminStatus();
  console.log(JSON.stringify(s.keeper.attempts.filter((a) => a.betId === String(betId)), null, 2));
  die(`bet ${betId} still live at deadline + 5 min`);
}
const settleLogs = await pub.getContractEvents({
  address: SEPOLIA.oddsBook,
  abi: oddsBookAbi,
  fromBlock: taken.blockNumber,
  args: { betId },
});
const settleLog = settleLogs.find((l) => l.eventName === 'BetSettled' || l.eventName === 'BetRefunded');
if (!settleLog) die(`no BetSettled/BetRefunded log for bet ${betId}`);
const settleTx = await pub.getTransaction({ hash: settleLog.transactionHash });
const settleReceipt = await pub.getTransactionReceipt({ hash: settleLog.transactionHash });
const outcome = ['Pending', 'Yes (maya wins)', 'No (leo wins)', 'Refund'][bet.outcome]!;
log(`    settled: ${outcome}  ${ETHERSCAN}${settleLog.transactionHash}  gas ${settleReceipt.gasUsed}`);
check(settleTx.from.toLowerCase() === keeperAddress.toLowerCase(), `settle tx sent by the keeper relayer (${settleTx.from})`);
check(!who.has(settleTx.from.toLowerCase()), 'settle tx not sent by a smoke wallet');
check(bet.outcome !== 3, 'settled with real Hermes data (not a no-data refund)');
const recordEv = settleLogs.find((l) => l.eventName === 'RecordWritten' || l.eventName === 'RecordWriteFailed');
check(recordEv?.eventName === 'RecordWritten', `RecordWritten emitted in the settle tx`);
const status5 = await adminStatus();
const attempt = status5.keeper.attempts.find((a) => a.txHash?.toLowerCase() === settleLog.transactionHash.toLowerCase());
check(!!attempt?.ok, `keeper logged the attempt (${attempt?.action ?? 'missing'}, ok=${attempt?.ok})`);

// 6. Claims: any claimable payout, plus the side bet.
for (const [name, acct] of [['maya', maya], ['leo', leo], ['priya', priya]] as const) {
  const owed = await pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claimable', args: [acct.address] });
  if (owed > 0n) await send(acct, `${name}: claim ${usd(owed)}`, { address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claim', args: [] });
  else log(`6.  ${name}: nothing claimable (payouts were pushed)`);
}
const [sideYes, sideNo] = await pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'sideStakeOf', args: [betId, priya.address] });
if (sideYes + sideNo > 0n) {
  const before = await usdcOf(priya.address);
  await send(priya, 'priya: claimSide', { address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claimSide', args: [betId] });
  log(`    priya side claim paid ${usd((await usdcOf(priya.address)) - before)} (one-sided pool refunds the stake)`);
}

// 7. The offerer's record changed on ENS.
const recordAfter = await readText(pub, mayaName, 'odds-record');
log(`7.  ${mayaName} odds-record after: ${JSON.stringify(recordAfter)}`);
check(recordAfter !== null && recordAfter !== recordBefore, 'odds-record changed after settlement');
const statusSettlement = (await adminStatus()).settlements.find((s) => s.betId === String(betId));
log(`    /admin/status settlement: ${JSON.stringify(statusSettlement ?? null)}`);

// 8. Escrow: this bet and offer hold nothing; the book holds exactly what open items need.
const offer = await getOffer(offerId);
bet = await getBet(betId);
check(!offer.open && offer.offererRemaining === 0n && offer.takerRemaining === 0n, `offer ${offerId} closed with 0 remaining`);
check(bet.status === 2 || bet.status === 3, `bet ${betId} is settled/refunded (status ${bet.status})`);
check(bet.sideLeft === 0n, `bet ${betId} side pool fully claimed (sideLeft ${bet.sideLeft})`);
const [sy, sn] = await pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'sideStakeOf', args: [betId, priya.address] });
check(sy + sn === 0n, 'priya has no side stake left on the bet');

const [nextOfferId, nextBetId] = await Promise.all([
  pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'nextOfferId' }),
  pub.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'nextBetId' }),
]);
const range = (n: bigint) => Array.from({ length: Number(n) - 1 }, (_, i) => BigInt(i + 1));
const offers = await pub.multicall({
  allowFailure: false,
  contracts: range(nextOfferId).map((id) => ({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [id] }) as const),
});
const bets = await pub.multicall({
  allowFailure: false,
  contracts: range(nextBetId).map((id) => ({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getBet', args: [id] }) as const),
});
const claimLogs = await pub.getContractEvents({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, eventName: 'PayoutClaimable', fromBlock: SEPOLIA.deployBlock });
const claimants = [...new Set(claimLogs.map((l) => l.args.account!))];
const owed = claimants.length
  ? await pub.multicall({
      allowFailure: false,
      contracts: claimants.map((a) => ({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'claimable', args: [a] }) as const),
    })
  : [];
const inOffers = offers.reduce((s, o) => s + (o.open ? o.offererRemaining : 0n), 0n);
const inBets = bets.reduce((s, b) => s + (b.status === 1 ? b.offererStake + b.takerStake : 0n) + b.sideLeft, 0n);
const inClaims = owed.reduce((s, x) => s + x, 0n);
const expected = inOffers + inBets + inClaims;
const held = await usdcOf(SEPOLIA.oddsBook);
log(`8.  book holds ${usd(held)}; expected ${usd(expected)} = open offers ${usd(inOffers)} + bets/side pools ${usd(inBets)} + claimable ${usd(inClaims)} (${offers.length} offers, ${bets.length} bets)`);
check(held === expected, 'USDC.balanceOf(OddsBook) equals the escrow the open items need');

const bal1 = { maya: await usdcOf(maya.address), leo: await usdcOf(leo.address), priya: await usdcOf(priya.address) };
const delta = (a: bigint, b: bigint) => `${a >= b ? '+' : '-'}${formatUnits(a >= b ? a - b : b - a, 6)}`;
log(`    net: maya ${delta(bal1.maya, bal0.maya)}, leo ${delta(bal1.leo, bal0.leo)}, priya ${delta(bal1.priya, bal0.priya)} USDC`);

if (failures.length) {
  console.log(`\nSMOKE FAILED (${failures.length}): ${failures.join('; ')}`);
  process.exit(1);
}
console.log(`\nSMOKE PASSED in ${Math.round((Date.now() - t0) / 1000)} s: offer ${offerId}, bet ${betId}, ${outcome}, settled by the keeper in ${settleLog.transactionHash}`);
