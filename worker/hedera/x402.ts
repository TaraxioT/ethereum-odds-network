// x402 on Hedera testnet (D86): the formula sells its fair number for 0.01 HBAR, and the AI agent buys it.
//
// x402 is a way to pay for one HTTP request. The server answers `402 Payment Required` with a price; the
// client signs a payment and asks again in a `PAYMENT-SIGNATURE` header; the server hands the payment to a
// facilitator (here the free public one at x402.org), which checks it (`/verify`), adds its own signature
// as the fee payer and submits it (`/settle`). Only then is the data served.
//
// On Hedera the payment is a plain `TransferTransaction` (the "exact" scheme, `cryptoTransfer` method):
// buyer -0.01 HBAR, seller +0.01 HBAR, with the transaction id naming the facilitator's account, so the
// facilitator pays the network fee. It is built here with the Hedera SDK the Worker already loads, not with
// `@x402/hedera`, whose second Hedera SDK would have to go through the Worker build too (D86).
// Spec: https://github.com/x402-foundation/x402/blob/main/specs/schemes/exact/scheme_exact_hedera.md
import { hexToBytes } from 'viem';
import { HEDERA } from '../../core/hedera';
import { X402 } from '../../core/hedera-judgment';
export { mirrorTxId } from '../../core/hedera-judgment';
import { loadSdk, newClient, type Writer } from './hcs';

/** What the seller asks for: one `accepts` entry of a 402 answer (x402 v2 `PaymentRequirements`). */
export interface PaymentRequirements {
  scheme: 'exact';
  network: string;
  /** Tinybars, as a string. */
  amount: string;
  /** "0.0.0" is HBAR. */
  asset: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra: { feePayer: string };
}

export interface Resource {
  url: string;
  description: string;
  mimeType: string;
}

/** What the buyer sends back, base64 JSON in the `PAYMENT-SIGNATURE` header (x402 v2 `PaymentPayload`). */
export interface PaymentPayload {
  x402Version: 2;
  resource?: Resource;
  accepted: PaymentRequirements;
  payload: { transaction: string };
}

/** The facilitator's answer to /settle. `transaction` is the Hedera transaction id ("0.0.9185802@1733…"). */
export interface Settlement {
  success: boolean;
  errorReason?: string;
  transaction?: string;
  transactionId?: string;
  network?: string;
  payer?: string;
}

/** The price of the formula's fair number: 0.01 HBAR to the formula's own account. */
export function requirements(): PaymentRequirements {
  return {
    scheme: 'exact',
    network: X402.network,
    amount: String(X402.priceTinybars),
    asset: '0.0.0',
    payTo: HEDERA.agents.quoter.accountId,
    maxTimeoutSeconds: X402.maxTimeoutSeconds,
    extra: { feePayer: X402.feePayer },
  };
}

const b64json = (v: unknown) => btoa(JSON.stringify(v));
export function decodeHeader<T>(h: string | null): T | null {
  if (!h) return null;
  try {
    return JSON.parse(atob(h.trim())) as T;
  } catch {
    return null;
  }
}

/** The `402 Payment Required` answer: the price in the `PAYMENT-REQUIRED` header and, for people, in the body too. */
export function paymentRequired(resource: Resource, error: string): Response {
  const body = { x402Version: 2, error, resource, accepts: [requirements()] };
  return new Response(JSON.stringify(body), {
    status: 402,
    headers: {
      'content-type': 'application/json',
      'PAYMENT-REQUIRED': b64json(body),
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE',
    },
  });
}

export const paymentResponseHeader = (s: Settlement) => b64json(s);

/**
 * Does a payload ask for exactly what we sell? Checked before the facilitator sees it, so a payload for
 * another price, seller, network or fee payer is turned away cheaply. The facilitator then checks the
 * transaction itself (amounts, signature, fee payer).
 */
export function matchesOurPrice(p: PaymentPayload | null): string | null {
  if (!p || typeof p !== 'object') return 'the PAYMENT-SIGNATURE header is not base64 JSON';
  if (p.x402Version !== 2) return 'only x402 version 2 is accepted';
  const want = requirements();
  const got = p.accepted;
  if (!got) return 'the payment says nothing about what it accepts';
  for (const k of ['scheme', 'network', 'amount', 'asset', 'payTo'] as const) {
    if (String(got[k]) !== want[k]) return `the payment's ${k} is ${String(got[k])}, not ${want[k]}`;
  }
  if (got.extra?.feePayer !== want.extra.feePayer) return `the payment's fee payer is not ${want.extra.feePayer}`;
  if (typeof p.payload?.transaction !== 'string' || p.payload.transaction.length < 40) return 'the payment has no transaction';
  return null;
}

// ---- the buyer's side ---------------------------------------------------------------------------

/**
 * Build and sign the payment: a transfer of `amount` tinybars from the buyer to `payTo`, whose transaction
 * id names the fee payer, so the fee payer's signature is still missing. Returns the transaction as Base64.
 */
export async function buildPayment(buyer: Writer, req: PaymentRequirements): Promise<string> {
  if (req.asset !== '0.0.0') throw new Error('only HBAR payments are built here');
  const { AccountId, Hbar, PrivateKey, TransactionId, TransferTransaction } = await loadSdk();
  const client = await newClient();
  try {
    const amount = Hbar.fromTinybars(req.amount);
    const tx = new TransferTransaction()
      .addHbarTransfer(AccountId.fromString(buyer.accountId), amount.negated())
      .addHbarTransfer(AccountId.fromString(req.payTo), amount)
      .setTransactionId(TransactionId.generate(AccountId.fromString(req.extra.feePayer)))
      .setTransactionMemo('x402 fair number')
      .freezeWith(client);
    await tx.sign(PrivateKey.fromBytesECDSA(hexToBytes(buyer.key)));
    return bytesToBase64(tx.toBytes());
  } finally {
    client.close();
  }
}

export function bytesToBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

export const base64ToBytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

// ---- the facilitator ----------------------------------------------------------------------------

async function facilitator<T>(path: 'verify' | 'settle', payload: PaymentPayload, req: PaymentRequirements): Promise<T> {
  const r = await fetch(`${X402.facilitator}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ x402Version: 2, paymentPayload: payload, paymentRequirements: req }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await r.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`the facilitator's /${path} answered ${r.status}: ${text.slice(0, 160)}`);
  }
  return body as T;
}

/**
 * Check the payment with the facilitator, then have it submitted. Resolves with the settlement once the
 * network has accepted the transfer; never serves anything itself.
 */
export async function verifyAndSettle(payload: PaymentPayload): Promise<Settlement> {
  const req = requirements();
  const v = await facilitator<{ isValid: boolean; invalidReason?: string; invalidMessage?: string; payer?: string }>('verify', payload, req);
  if (!v.isValid) return { success: false, errorReason: [v.invalidReason, v.invalidMessage].filter(Boolean).join(': ') || 'not valid', payer: v.payer };
  const s = await facilitator<Settlement>('settle', payload, req);
  return { ...s, transaction: s.transaction || s.transactionId };
}

/**
 * The buyer's whole round trip against a paid URL: ask, read the price, pay, ask again. Returns the data
 * and the settlement, or throws with the reason. `fetcher` lets the Worker call its own route directly; `build`
 * signs the payment (tests pass a stand-in: the Node build of @hashgraph/sdk is too large for the workerd test pool).
 */
export async function buy<T>(
  url: string,
  buyer: Writer,
  fetcher: (req: Request) => Promise<Response> = (req) => fetch(req),
  build: (buyer: Writer, req: PaymentRequirements) => Promise<string> = buildPayment,
): Promise<{ data: T; settlement: Settlement }> {
  const first = await fetcher(new Request(url));
  if (first.status !== 402) throw new Error(`expected 402 Payment Required, got ${first.status}`);
  const asked = decodeHeader<{ accepts: PaymentRequirements[]; resource?: Resource }>(first.headers.get('PAYMENT-REQUIRED'));
  const req = asked?.accepts.find((a) => a.scheme === 'exact' && a.network === X402.network && a.asset === '0.0.0');
  if (!req) throw new Error('the seller asked for no HBAR payment on Hedera testnet');
  if (Number(req.amount) > X402.priceTinybars) throw new Error(`the seller asked ${req.amount} tinybars, more than the ${X402.priceTinybars} the agent will pay`);
  const transaction = await build(buyer, req);
  const payload: PaymentPayload = { x402Version: 2, resource: asked?.resource, accepted: req, payload: { transaction } };
  const second = await fetcher(new Request(url, { headers: { 'PAYMENT-SIGNATURE': b64json(payload) } }));
  const settlement = decodeHeader<Settlement>(second.headers.get('PAYMENT-RESPONSE')) ?? { success: false };
  if (!second.ok) {
    const why = settlement.errorReason ?? ((await second.json().catch(() => ({}))) as { error?: string }).error ?? String(second.status);
    throw new Error(`payment refused: ${why}`);
  }
  return { data: (await second.json()) as T, settlement };
}
