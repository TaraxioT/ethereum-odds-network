// Live proof of the Uniswap integration on Sepolia. Run: pnpm uniswap:demo [steps]
// Steps (default all, in order): fund, treasury, bet, take, batch, pref, payout
//   fund      sepolia-deployer sends 0.1 ETH to the demo test user if it has < 0.05 ETH
//   treasury  sepolia-deployer swaps 0.05 ETH -> USDC (exact input) to fund agents
//   bet       test user: swap ETH -> exactly the USDC needed, then take an open offer or post one
//   take      test user: swap ETH -> exact USDC, then take an offer (the deployer posts one if none is open)
//   batch     /swap_5792 calls + approve + postOffer as one batch; probes wallet_sendCalls,
//             then sends the same calls one by one from the plain EOA
//   pref      set payment-preference on probe.odds-zzcvgh.eth to native ETH on Sepolia
//   payout    sepolia-deployer (probe's address): claim if anything is claimable, then swap
//             1 USDC of winnings into the preferred token
// Env: UNISWAP_API_KEY, SEPOLIA_RPC_URL, AGENT_MNEMONIC, PYTH_API_KEY (from ENV_FILE, .dev.vars or .env).
// Needs foundry's `cast` and the `sepolia-deployer` keystore (empty password). Never prints keys.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  formatUnits,
  http,
  parseEther,
  parseEventLogs,
  zeroAddress,
  type Account,
  type Hash,
} from 'viem';
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { oddsBookAbi } from '../core/abi';
import { AtTimeKind, KEY_INDEX, SEPOLIA, encodeAtTime, price18 } from '../core/chain';
import { feedByLabel } from '../core/feeds';
import {
  NATIVE,
  createTradingApi,
  encodePaymentEntry,
  payoutInPreferred,
  readPaymentPreference,
  sendCallsSequentially,
  swapThenPost,
  swapThenTake,
  approveIfNeeded,
  type FlowContext,
  type OfferInput,
  type TxRequest,
  type Wallet,
} from '../worker/uniswap';

for (const f of [process.env.ENV_FILE, '.dev.vars', '.env']) {
  if (f && existsSync(f)) process.loadEnvFile(f);
}
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} is not set`);
  return v;
};

const TEST_USER = Number(process.env.DEMO_TEST_USER ?? 10); // index 1010; 1000-1004 belong to other demos
const PROBE_NAME = 'probe.odds-zzcvgh.eth';
const PROBE_RESOLVER = '0xf1ad7D5F95f7C5756b3ad750E1d47ebA69154277';
const STAKE = 2_000_000n; // 2 USDC
const LOG_FILE = process.env.DEMO_LOG ?? 'uniswap-demo.log.json';

const steps = (process.argv[2] ?? 'fund,treasury,bet,take,batch,pref,payout').split(',');
const etherscan = (h: string) => `https://sepolia.etherscan.io/tx/${h}`;
const log: Record<string, unknown> = { at: new Date().toISOString() };
const save = () => writeFileSync(LOG_FILE, JSON.stringify(log, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
const say = (...a: unknown[]) => console.log(...a);

const transport = http(need('SEPOLIA_RPC_URL'));
const publicClient = createPublicClient({ chain: sepolia, transport });
const api = createTradingApi({ apiKey: need('UNISWAP_API_KEY') });

function deployerAccount(): Account {
  const out = execFileSync('cast', ['wallet', 'decrypt-keystore', 'sepolia-deployer', '--unsafe-password', ''], { encoding: 'utf8' });
  const key = /0x[0-9a-fA-F]{64}/.exec(out)?.[0];
  if (!key) throw new Error('could not read the sepolia-deployer keystore');
  return privateKeyToAccount(key as `0x${string}`);
}
const wallet = (account: Account): Wallet => createWalletClient({ account, chain: sepolia, transport });
const ctxFor = (w: Wallet): FlowContext => ({
  wallet: w,
  publicClient,
  api,
  onTx: (step, hash, r) => say(`  ${step}: ${etherscan(hash)} (gas ${r.gasUsed}, ${r.status})`),
});
const usdcOf = (a: `0x${string}`) => publicClient.readContract({ address: SEPOLIA.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [a] });

async function ethPrice(): Promise<number> {
  const id = feedByLabel('ETH')!.id;
  const res = await fetch(`https://hermes.pyth.network/v2/updates/price/latest?ids[]=${id}&parsed=true`, {
    headers: { Authorization: `Bearer ${need('PYTH_API_KEY')}` },
  });
  const body = (await res.json()) as { parsed: { price: { price: string; expo: number } }[] };
  const p = body.parsed[0]!.price;
  return Number(p.price) * 10 ** p.expo;
}

/** A small "ETH at or above $X in one hour" offer, 2 USDC a side, open for 30 minutes. */
async function demoOffer(stake: bigint): Promise<OfferInput> {
  const level = Math.round((await ethPrice()) / 10) * 10;
  const now = BigInt(Math.floor(Date.now() / 1000));
  return {
    source: SEPOLIA.atTimeSource,
    params: encodeAtTime('ETH', AtTimeKind.Above, price18(level)),
    offererStake: stake,
    takerStake: stake,
    expiresAt: now + 30n * 60n,
    deadline: now + 60n * 60n,
    duration: 0n,
    challengeTo: zeroAddress,
  };
}

async function findOpenOffer(me: `0x${string}`): Promise<{ offerId: bigint; takerAmount: bigint } | null> {
  const next = await publicClient.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'nextOfferId' });
  const now = BigInt(Math.floor(Date.now() / 1000));
  for (let id = next - 1n; id >= 0n && id >= next - 50n; id--) {
    const o = await publicClient.readContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'getOffer', args: [id] });
    if (!o.open || o.expiresAt < now + 120n || o.offerer.toLowerCase() === me.toLowerCase()) continue;
    if (o.challengeTo !== zeroAddress && o.challengeTo.toLowerCase() !== me.toLowerCase()) continue;
    if (o.takerRemaining === 0n) continue;
    const takerAmount = o.takerRemaining < STAKE ? o.takerRemaining : STAKE;
    try {
      await publicClient.simulateContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'take', args: [id, takerAmount], account: me });
    } catch (e) {
      // Allowance/balance errors are expected before the swap; anything else rules the offer out.
      if (!/allowance|balance|ERC20|transfer/i.test(String(e))) continue;
    }
    return { offerId: id, takerAmount };
  }
  return null;
}

const deployer = deployerAccount();
const user = mnemonicToAccount(need('AGENT_MNEMONIC'), { addressIndex: KEY_INDEX.testUser(TEST_USER) });
log.deployer = deployer.address;
log.testUser = { index: KEY_INDEX.testUser(TEST_USER), address: user.address };
say(`deployer ${deployer.address}; test user ${KEY_INDEX.testUser(TEST_USER)} ${user.address}`);

if (steps.includes('fund')) {
  const bal = await publicClient.getBalance({ address: user.address });
  say(`\n[fund] test user has ${formatEther(bal)} ETH`);
  if (bal < parseEther('0.05')) {
    const w = wallet(deployer);
    const hash = await w.sendTransaction({ to: user.address, value: parseEther('0.1') });
    const r = await publicClient.waitForTransactionReceipt({ hash });
    say(`  funded 0.1 ETH: ${etherscan(hash)} (${r.status})`);
    log.fund = { hash, status: r.status };
    save();
  }
}

if (steps.includes('treasury')) {
  say('\n[treasury] sepolia-deployer swaps 0.05 ETH -> USDC');
  const ctx = ctxFor(wallet(deployer));
  const before = await usdcOf(deployer.address);
  const quote = await api.quoteExactIn({ tokenIn: NATIVE, tokenOut: SEPOLIA.usdc, amount: parseEther('0.05'), swapper: deployer.address });
  say(`  quote: ${formatUnits(quote.amountOut, 6)} USDC (min ${formatUnits(quote.minAmountOut, 6)}), route ${quote.routeString} — testnet rate, not a price`);
  const tx = await api.buildSwap(quote, { permit2Disabled: true });
  const [hash] = await sendCallsSequentially(ctx, [tx], 'swap 0.05 ETH');
  const after = await usdcOf(deployer.address);
  say(`  USDC ${formatUnits(before, 6)} -> ${formatUnits(after, 6)} (+${formatUnits(after - before, 6)})`);
  log.treasury = { hash, usdcBefore: before, usdcAfter: after, received: after - before, quotedOut: quote.amountOut, route: quote.routeString };
  save();
}

if (steps.includes('bet')) {
  say('\n[bet] swap ETH -> exact USDC, then bet');
  const ctx = ctxFor(wallet(user));
  const open = await findOpenOffer(user.address);
  if (open) {
    say(`  taking offer #${open.offerId} for ${formatUnits(open.takerAmount, 6)} USDC`);
    const r = await swapThenTake(ctx, open);
    say(`  bet #${r.betId}`);
    log.bet = { mode: 'take', offerId: open.offerId, ...r, swap: r.swap && { hash: r.swap.hash, ethIn: r.swap.quote.maxAmountIn, usdcReceived: r.swap.usdcReceived } };
  } else {
    say('  no open offer to take; posting one');
    const input = await demoOffer(STAKE);
    const r = await swapThenPost(ctx, { input });
    say(`  offer #${r.offerId}`);
    log.bet = { mode: 'post', input, ...r, swap: r.swap && { hash: r.swap.hash, ethIn: r.swap.quote.maxAmountIn, usdcReceived: r.swap.usdcReceived } };
  }
  save();
}

if (steps.includes('take')) {
  say('\n[take] swap ETH -> exact USDC, then take an offer (sepolia-deployer posts one if none is open)');
  let open = await findOpenOffer(user.address);
  if (!open) {
    const d = ctxFor(wallet(deployer));
    const input = await demoOffer(STAKE);
    await approveIfNeeded(d, SEPOLIA.usdc, SEPOLIA.oddsBook, input.offererStake);
    const { request, result } = await publicClient.simulateContract({ address: SEPOLIA.oddsBook, abi: oddsBookAbi, functionName: 'postOffer', args: [input], account: deployer });
    const hash = await d.wallet.writeContract(request);
    await publicClient.waitForTransactionReceipt({ hash });
    say(`  deployer posted offer #${result}: ${etherscan(hash)}`);
    log.takeOfferPost = { offerId: result, hash };
    open = { offerId: result, takerAmount: STAKE };
  }
  const r = await swapThenTake(ctxFor(wallet(user)), open);
  say(`  bet #${r.betId}`);
  log.take = { offerId: open.offerId, ...r, swap: r.swap && { hash: r.swap.hash, ethIn: r.swap.quote.maxAmountIn, usdcReceived: r.swap.usdcReceived } };
  save();
}

if (steps.includes('batch')) {
  say('\n[batch] /swap_5792 + approve + postOffer');
  const w = wallet(user);
  const ctx = ctxFor(w);
  const stake = 1_000_000n;
  const quote = await api.quoteExactUsdcOut({ tokenIn: NATIVE, usdcAmount: stake, swapper: user.address });
  const batch = await api.buildSwapBatch(quote);
  const input = await demoOffer(stake);
  const calls: TxRequest[] = [
    ...batch.calls,
    { to: SEPOLIA.usdc, data: encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [SEPOLIA.oddsBook, stake] }), value: 0n },
    { to: SEPOLIA.oddsBook, data: encodeFunctionData({ abi: oddsBookAbi, functionName: 'postOffer', args: [input] }), value: 0n },
  ];
  say(`  ${calls.length} calls (${batch.calls.length} from Uniswap)`);
  let capabilities: string;
  try {
    capabilities = JSON.stringify(await publicClient.request({ method: 'wallet_getCapabilities' as never, params: [user.address] as never }));
  } catch (e) {
    capabilities = `error: ${(e as Error).message.split('\n')[0]}`;
  }
  say(`  wallet_getCapabilities on the RPC node: ${capabilities}`);
  let sendCalls: string;
  try {
    const r = await w.sendCalls({ calls, forceAtomic: true });
    sendCalls = `ok ${JSON.stringify(r)}`;
  } catch (e) {
    sendCalls = `error: ${(e as Error).message.split('\n')[0]}`;
  }
  say(`  wallet.sendCalls (atomic) from a local key: ${sendCalls}`);
  // The plain-EOA path: the same calls, one transaction each, waiting for each receipt.
  const balBefore = await usdcOf(user.address);
  const hashes = await sendCallsSequentially(ctx, calls, 'batch');
  const receipt = await publicClient.getTransactionReceipt({ hash: hashes[hashes.length - 1]! });
  const [posted] = parseEventLogs({ abi: oddsBookAbi, eventName: 'OfferPosted', logs: receipt.logs });
  say(`  offer #${posted?.args.offerId} posted; USDC before ${formatUnits(balBefore, 6)}`);
  log.batch = { capabilities, sendCalls, hashes, offerId: posted?.args.offerId, ethIn: quote.maxAmountIn };
  save();
}

if (steps.includes('pref')) {
  say(`\n[pref] ${PROBE_NAME} payment-preference = native ETH on Sepolia`);
  const value = encodePaymentEntry(sepolia.id);
  execFileSync('bash', ['scripts/ens/set-data.sh', PROBE_NAME, PROBE_RESOLVER, 'payment-preference', value], { stdio: 'inherit' });
  const pref = await readPaymentPreference(publicClient, PROBE_NAME, { universalResolver: SEPOLIA.universalResolver });
  say(`  read back: ${JSON.stringify(pref)}`);
  log.pref = { name: PROBE_NAME, value, readBack: pref };
  save();
}

if (steps.includes('payout')) {
  say(`\n[payout] ${deployer.address} (${PROBE_NAME}) claims and swaps 1 USDC of winnings into its preferred token`);
  const ctx = ctxFor(wallet(deployer));
  const ethBefore = await publicClient.getBalance({ address: deployer.address });
  const r = await payoutInPreferred(ctx, { ensName: PROBE_NAME, amount: 1_000_000n });
  const ethAfter = await publicClient.getBalance({ address: deployer.address });
  let gas = 0n;
  for (const h of [r.claimHash, r.approveHash, r.swapHash].filter(Boolean) as Hash[]) {
    const rc = await publicClient.getTransactionReceipt({ hash: h });
    gas += rc.gasUsed * rc.effectiveGasPrice;
  }
  say(`  preference ${r.preference.token} (${r.preference.source}); swapped ${formatUnits(r.usdcIn, 6)} USDC; expected ${formatEther(r.expectedOut)} ETH (min ${formatEther(r.minOut)}); ETH received ${formatEther(ethAfter - ethBefore + gas)} (net of gas)`);
  log.payout = { ...r, ethReceived: ethAfter - ethBefore + gas };
  save();
}

say(`\nlog written to ${LOG_FILE}`);
