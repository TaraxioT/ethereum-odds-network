// The formula's paid data (D86) and the AI agent's public scorecard (D88).
//   GET /api/hedera/x402/fair-odds?offer=<id>  public, paid: 0.01 HBAR over x402 to the formula's account
//                                               buys the formula's fair chance for one open offer
//   GET /api/hedera/scorecard                   public: calibration, books, lessons, rebuilt from the topic
//   POST /admin/hedera/x402-check               admin only: the AI agent buys one number, end to end (0.01 HBAR)
//
// The fair-odds route is open to any agent with a Hedera testnet account: it answers 402 with the price,
// and serves the number only after the x402.org facilitator has settled the payment on Hedera. The AI
// agent buys through this same handler (called in-process by the desk), from its own account.
import { decodeChainlinkAtTime, HEDERA, claimText, levelUsd, type Asset, type KindName } from '../../core/hedera';
import { X402, type FairOdds } from '../../core/hedera-judgment';
import { HEDERA_DESK_NAME } from '../durable/hedera';
import { bearerMatches, error, json } from '../http';
import { formulaChance, getOffer, history, now, short, type Round } from './chain';
import { publish } from './hcs';
import { saucerHbar } from './saucerswap';
import { decodeHeader, matchesOurPrice, paymentRequired, paymentResponseHeader, verifyAndSettle, type PaymentPayload, type Settlement } from './x402';

/** Where the paid route lives for outside buyers (and the resource URL the AI agent's payments name). */
export const PUBLIC_ORIGIN = 'https://oddsdesk.mathew.workers.dev';

/** The mean size of a move between Chainlink updates, as a share of the price. */
export function swingOf(hist: Round[]): number {
  const moves = hist.slice(1).map((r, i) => Math.abs(r.price / hist[i]!.price - 1));
  return moves.length ? moves.reduce((a, b) => a + b, 0) / moves.length : 0;
}

/** The formula's number for one offer, from live Chainlink rounds. */
export async function fairOddsFor(offer: number, q: { asset: Asset; kind: KindName; line: number; deadline: number }): Promise<FairOdds> {
  const [hist, saucer] = await Promise.all([history(q.asset), saucerHbar()]);
  const t = now();
  const last = hist.at(-1)!;
  return {
    offer,
    claim: claimText(q),
    ...q,
    chance: Math.round(formulaChance(q.asset, q.kind, q.line, q.deadline, hist, t) * 1000) / 10,
    price: last.price,
    priceAge: t - last.at,
    swing: Math.round(swingOf(hist) * 1e6) / 1e6,
    saucerHbar: saucer,
    at: t,
  };
}

const withHeaders = (r: Response, h: Record<string, string>) => {
  for (const [k, v] of Object.entries(h)) r.headers.set(k, v);
  return r;
};

/**
 * The paid route. Checks the offer before asking for money (no charge for an offer that isn't open), works
 * out the number before settling (no charge if it can't), and serves it only after the facilitator has
 * settled. The seller's `earned` message goes to the topic in the background.
 */
export async function fairOdds(req: Request, env: Env, waitUntil: (p: Promise<unknown>) => void): Promise<Response> {
  const url = new URL(req.url);
  const id = Number(url.searchParams.get('offer'));
  if (!url.searchParams.get('offer') || !Number.isInteger(id) || id < 0) return error(400, 'send ?offer=<an open offer number on the Hedera book>');
  let q: { asset: Asset; kind: KindName; line: number; deadline: number };
  try {
    const on = await getOffer(id);
    const decoded = on.open && on.source.toLowerCase() === HEDERA.source.toLowerCase() ? decodeChainlinkAtTime(on.params) : null;
    if (!decoded || on.takerRemaining === 0n) return error(404, `offer ${id} is not open on the Hedera book`);
    q = { asset: decoded.asset, kind: decoded.kind === 0 ? 'above' : 'below', line: levelUsd(decoded.a), deadline: Number(on.deadline) };
  } catch (e) {
    return error(502, `could not read offer ${id} from Hedera: ${short(e)}`);
  }
  const resource = { url: `${PUBLIC_ORIGIN}${X402.path}?offer=${id}`, description: `The formula's fair chance for offer ${id} ("${claimText(q)}")`, mimeType: 'application/json' };
  const header = req.headers.get('PAYMENT-SIGNATURE') ?? req.headers.get('X-PAYMENT');
  if (!header) return paymentRequired(resource, 'PAYMENT-SIGNATURE header is required');
  const payload = decodeHeader<PaymentPayload>(header);
  const bad = matchesOurPrice(payload);
  if (bad) return paymentRequired(resource, bad);

  let data: FairOdds;
  try {
    data = await fairOddsFor(id, q);
  } catch (e) {
    return error(503, `the formula could not price offer ${id} right now, so nothing was charged: ${short(e)}`);
  }
  const s: Settlement = await verifyAndSettle(payload!).catch((e: unknown) => ({ success: false, errorReason: `facilitator unreachable: ${short(e)}` }));
  if (!s.success || !s.transaction) {
    return withHeaders(paymentRequired(resource, `payment not settled: ${s.errorReason ?? 'unknown reason'}`), { 'PAYMENT-RESPONSE': paymentResponseHeader(s) });
  }
  const key = env.HEDERA_QUOTER_KEY;
  if (key && HEDERA.topic) {
    const writer = { accountId: HEDERA.agents.quoter.accountId, key: (key.startsWith('0x') ? key : `0x${key}`) as `0x${string}` };
    waitUntil(
      publish(writer, { t: 'earned', id: s.transaction, from: s.payer ?? 'unknown', amount: X402.priceTinybars, what: `fair number for offer ${id}`, offer: id }).catch((e: unknown) =>
        console.error(JSON.stringify({ msg: 'x402 earned message failed', error: short(e) })),
      ),
    );
  }
  return json({ ok: true, ...data, paid: { transaction: s.transaction, payer: s.payer, amount: X402.priceTinybars } }, { headers: { 'PAYMENT-RESPONSE': paymentResponseHeader(s), 'access-control-allow-origin': '*', 'access-control-expose-headers': 'PAYMENT-RESPONSE' } });
}

export async function getScorecard(env: Env): Promise<Response> {
  return json(await env.HEDERA.getByName(HEDERA_DESK_NAME).judgment(), { headers: { 'cache-control': 'public, max-age=15', 'access-control-allow-origin': '*' } });
}

export async function adminX402Check(req: Request, env: Env): Promise<Response> {
  if (!(await bearerMatches(req, env.ADMIN_TOKEN))) return error(401, 'unauthorized');
  const r = await env.HEDERA.getByName(HEDERA_DESK_NAME).buyOnce();
  return r.ok ? json(r) : error(502, r.error);
}
