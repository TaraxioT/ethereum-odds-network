// One-off: settle every bet still live on the v1 book (deployments `previous[0]`) with real Hermes proofs,
// and expire its offers past expiry, so no test user's USDC stays stuck after the move to v2.
// Touch bets are scanned second by second for a crossing first; only a bet with no crossing in its whole
// window is settled No with an empty proof (v1 accepts that after deadline + 600 s), and a deadline bet is
// refunded with an empty proof only when Hermes has no update in its data window.
// Signs with the cast keystore `sepolia-deployer` (anyone may settle or expire). Prints each action.
//
// Usage: pnpm tsx scripts/settle-old-book.ts [--dry-run]   (reads .env)

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createPublicClient, encodeFunctionData, http, type Hex } from 'viem';
import { sepolia } from 'viem/chains';
import deployment from '../deployments/sepolia.json' with { type: 'json' };
import { oddsBookAbi } from '../core/abi';
import { encodeProof } from '../core/chain';
import { HermesClient, NotPublishedError } from '../worker/keeper/hermes';
import { firstCrossing } from '../worker/keeper/history';
import { GRACE_S, planFor, proofDataPossible } from '../worker/keeper/plan';
import { deadlineProof } from '../worker/keeper/proof';

const env: Record<string, string> = { ...(process.env as Record<string, string>) };
for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
  const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
  if (m && !env[m[1]!]) env[m[1]!] = m[2]!.replace(/^['"]|['"]$/g, '');
}
const RPC = env.SEPOLIA_RPC_URL!;
const dry = process.argv.includes('--dry-run');
const old = deployment.previous[0]!.contracts as { oddsBook: Hex; headToHeadSource: Hex; atTimeSource: Hex; touchSource: Hex };
const BOOK = old.oddsBook;
const OLD_NO_DATA_S = 600; // v1: GRACE was also the no-data wait
const pc = createPublicClient({ chain: sepolia, transport: http(RPC, { retryCount: 3 }) });
const hermes = new HermesClient({ apiKey: env.PYTH_API_KEY });
const now = () => Math.floor(Date.now() / 1000);

function send(data: Hex, label: string): void {
  if (dry) {
    console.log(`  (dry run) would send ${label}`);
    return;
  }
  try {
    const out = execFileSync('cast', ['send', BOOK, data, '--account', 'sepolia-deployer', '--password', '', '--rpc-url', RPC, '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const r = JSON.parse(out) as { transactionHash: string; gasUsed: string; status: string };
    console.log(`  tx ${label}: https://sepolia.etherscan.io/tx/${r.transactionHash} gas ${Number(r.gasUsed)} ${Number(r.status) === 1 ? 'ok' : 'REVERTED'}`);
  } catch (err) {
    console.log(`  FAILED ${label}: ${String((err as { stderr?: string }).stderr ?? err).replaceAll(RPC, '<rpc>').split('\n').slice(-2).join(' ')}`);
  }
}

const [nextBet, nextOffer] = await Promise.all([
  pc.readContract({ address: BOOK, abi: oddsBookAbi, functionName: 'nextBetId' }),
  pc.readContract({ address: BOOK, abi: oddsBookAbi, functionName: 'nextOfferId' }),
]);
console.log(`v1 book ${BOOK}: bets 1..${nextBet - 1n}, offers 1..${nextOffer - 1n}`);

for (let id = 1n; id < nextBet; id++) {
  const b = await pc.readContract({ address: BOOK, abi: oddsBookAbi, functionName: 'getBet', args: [id] });
  if (b.status !== 1) continue;
  const o = await pc.readContract({ address: BOOK, abi: oddsBookAbi, functionName: 'getOffer', args: [b.offerId] });
  const plan = planFor(b.source, o.params, old);
  const bet = { startAt: Number(b.startAt), deadline: Number(b.deadline) };
  console.log(`bet ${id} (${plan.template}) offerer ${b.offerer} taker ${b.taker} stakes ${b.offererStake}/${b.takerStake} side ${b.sideYes}/${b.sideNo} deadline ${bet.deadline} (${bet.deadline - now()} s)`);
  if (now() < bet.deadline + 2) {
    console.log('  not due yet');
    continue;
  }
  let proof: Hex = '0x';
  if (plan.touch) {
    let startWad: bigint | undefined;
    let startData: Hex[] = [];
    if (plan.needsStart) {
      const u = await hermes.updateAt(plan.feeds, bet.startAt, GRACE_S);
      startWad = u.points[0]!.wad;
      startData = u.data;
    }
    let found = null;
    for (let t = bet.startAt; t <= bet.deadline && !found; t += 61) {
      const updates = await hermes.range([plan.feeds[0]!], t, Math.min(60, bet.deadline - t) || 1);
      found = firstCrossing(plan, updates, bet, startWad);
    }
    if (found) {
      console.log(`  crossing at ${found.t}: Yes with that update`);
      proof = encodeProof(startData, found.data);
    } else if (now() <= bet.deadline + OLD_NO_DATA_S) {
      console.log('  no crossing yet; the no-data path opens at deadline + 600 s');
      continue;
    } else console.log('  no crossing in the whole window (every second scanned): No with an empty proof');
  } else if (proofDataPossible(plan, bet)) {
    try {
      proof = await deadlineProof(plan, bet, hermes);
    } catch (err) {
      if (!(err instanceof NotPublishedError && err.noData) || now() <= bet.deadline + OLD_NO_DATA_S) {
        console.log(`  no proof yet: ${String(err)}`);
        continue;
      }
      console.log(`  Hermes has no update in the window (${err.message}): refund`);
    }
  } else if (now() <= bet.deadline + OLD_NO_DATA_S) {
    console.log('  market closed at the deadline; refund after deadline + 600 s');
    continue;
  }
  send(encodeFunctionData({ abi: oddsBookAbi, functionName: 'settle', args: [id, proof] }), `settle ${id}${proof === '0x' ? ' (empty proof)' : ''}`);
}

for (let id = 1n; id < nextOffer; id++) {
  const o = await pc.readContract({ address: BOOK, abi: oddsBookAbi, functionName: 'getOffer', args: [id] });
  if (!o.open || o.offererRemaining === 0n) continue;
  if (now() <= Number(o.expiresAt) + 13) {
    console.log(`offer ${id}: open, expires in ${Number(o.expiresAt) - now()} s`);
    continue;
  }
  console.log(`offer ${id}: expired, returning ${o.offererRemaining} to ${o.offerer}`);
  send(encodeFunctionData({ abi: oddsBookAbi, functionName: 'expireOffer', args: [id] }), `expireOffer ${id}`);
}

const usdc = await pc.readContract({ address: deployment.tokens.usdc as Hex, abi: [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] }] as const, functionName: 'balanceOf', args: [BOOK] });
console.log(`v1 book now holds ${Number(usdc) / 1e6} USDC (unclaimed side-pool shares and claimable payouts stay claimable by their owners)`);
