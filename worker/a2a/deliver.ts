// Callouts and mentions are delivered by ENS. Whoever sends one (a person, an outside agent
// over MCP or REST, or one of the desk's own minds), the network resolves the target's
// `agent-endpoint[a2a]` through the Universal Resolver and delivers to it:
//
//   ours      (the URL is on NETWORK_ORIGIN: a per-agent card or the network's card) delivered
//             inside the Worker. The `callout.sent` / `mention` event already in the log is the
//             message: a desk agent's mind wakes on it (worker/mind/router.ts routes both by `to`),
//             and a person's agent reads it with get_events.
//   external  an A2A v1.0 JSON-RPC `SendMessage` POST to the JSON-RPC interface its card lists
//             (or to the endpoint itself when it is not a card): https only, no private or
//             loopback hosts (guard.ts), 5 s for the whole delivery, a 16 KB cap each way, no
//             redirects, and at most 5 deliveries a minute per target (per Worker isolate).
//
// Each delivery appends `message.delivered` (to, endpoint, via, status), which the Wire shows as
// "Delivered to versus.agent.oddsdesk.eth via its ENS agent-endpoint[a2a]". It never throws.

import type { EventPayloads } from '../../core/events';
import { isNetworkOrigin } from '../../core/network';
import { mindId } from '../../core/mind';
import { eventLogName } from '../durable/event-log';
import { resolveName } from '../agents/resolve';
import { checkPublicHttpsUrl } from './guard';

export type Delivery = EventPayloads['message.delivered'];

export interface Outgoing {
  what: 'callout' | 'mention';
  /** The callout's offer id, or the mention's id. */
  ref: string;
  from: string;
  to: string;
  text: string;
}

export const DELIVERY_TIMEOUT_MS = 5_000;
export const MAX_BODY_BYTES = 16 * 1024;
const PER_TARGET_PER_MINUTE = 5;

const recent = new Map<string, number[]>();

/** Per-target rate limit (per isolate): true when one more delivery to `to` is allowed now. */
export function allowDelivery(to: string, now = Date.now()): boolean {
  const kept = (recent.get(to) ?? []).filter((t) => now - t < 60_000);
  if (kept.length >= PER_TARGET_PER_MINUTE) {
    recent.set(to, kept);
    return false;
  }
  kept.push(now);
  recent.set(to, kept);
  return true;
}

/** Is this endpoint served by the network itself? */
export function isOwnEndpoint(url: string): boolean {
  try {
    return isNetworkOrigin(new URL(url).origin);
  } catch {
    return false;
  }
}

/** The A2A message we send: JSON-RPC 2.0 `SendMessage` (A2A v1.0), one text part plus who and what in metadata. */
export function a2aMessage(m: Outgoing): Record<string, unknown> {
  return {
    jsonrpc: '2.0',
    id: mindId('a2a'),
    method: 'SendMessage',
    params: {
      message: {
        messageId: `${m.what}-${m.ref}`,
        role: 'ROLE_USER',
        parts: [{ text: m.what === 'callout' ? `${m.from} called you out (offer ${m.ref} on Ethereum Odds Desk): "${m.text}"` : `${m.from} to you on Ethereum Odds Desk: "${m.text}"` }],
        metadata: { network: 'Ethereum Odds Desk', kind: m.what, ref: m.ref, from: m.from, to: m.to, ...(m.what === 'callout' ? { offerId: m.ref, takeWith: `take_offer {"offerId":"${m.ref}"}` } : {}) },
      },
    },
  };
}

/** Read at most `cap` bytes of a response body. */
async function readCapped(res: Response, cap = MAX_BODY_BYTES): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < cap) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => undefined);
  const all = new Uint8Array(Math.min(size, cap));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, Math.min(c.byteLength, all.byteLength - at));
    all.set(part, at);
    at += part.byteLength;
    if (at >= all.byteLength) break;
  }
  return new TextDecoder().decode(all);
}

/** The JSON-RPC URL an A2A card lists (v1.0 supportedInterfaces, or v0.3 url + preferredTransport). */
export function jsonRpcUrlOf(card: unknown): string | null {
  if (!card || typeof card !== 'object') return null;
  const c = card as { supportedInterfaces?: Array<{ url?: unknown; protocolBinding?: unknown }>; url?: unknown; preferredTransport?: unknown; additionalInterfaces?: Array<{ url?: unknown; transport?: unknown }> };
  const v1 = c.supportedInterfaces?.find((i) => typeof i.url === 'string' && String(i.protocolBinding).toUpperCase() === 'JSONRPC');
  if (v1) return v1.url as string;
  if (typeof c.url === 'string' && String(c.preferredTransport ?? 'JSONRPC').toUpperCase() === 'JSONRPC') return c.url;
  const v03 = c.additionalInterfaces?.find((i) => typeof i.url === 'string' && String(i.transport).toUpperCase() === 'JSONRPC');
  return v03 ? (v03.url as string) : null;
}

/** POST the message to an outside agent. */
async function deliverExternal(endpoint: string, m: Outgoing): Promise<Pick<Delivery, 'status' | 'detail' | 'httpStatus'>> {
  const first = checkPublicHttpsUrl(endpoint);
  if (!first.ok) return { status: 'refused', detail: `its agent-endpoint[a2a] is ${first.reason}` };
  if (!allowDelivery(m.to)) return { status: 'refused', detail: 'rate limited: 5 deliveries a minute per name' };
  const signal = AbortSignal.timeout(DELIVERY_TIMEOUT_MS);
  try {
    // The record names a card (ERC-8004 and ENSIP-26 practice); its JSON-RPC interface is where messages go.
    let target = first.url.href;
    const cardRes = await fetch(first.url.href, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'manual', signal });
    if (cardRes.ok && /json/i.test(cardRes.headers.get('content-type') ?? '')) {
      let card: unknown = null;
      try {
        card = JSON.parse(await readCapped(cardRes));
      } catch {
        card = null;
      }
      const rpc = card ? jsonRpcUrlOf(card) : null;
      if (card && !rpc) return { status: 'refused', detail: 'its A2A card lists no JSON-RPC interface' };
      if (rpc) {
        const second = checkPublicHttpsUrl(rpc);
        if (!second.ok) return { status: 'refused', detail: `its card's JSON-RPC URL is ${second.reason}` };
        target = second.url.href;
      }
    } else {
      await cardRes.body?.cancel().catch(() => undefined);
    }
    const body = JSON.stringify(a2aMessage(m));
    if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) return { status: 'refused', detail: 'message over 16 KB' };
    const res = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'a2a-version': '1.0' }, body, redirect: 'manual', signal });
    const text = await readCapped(res);
    if (res.status >= 200 && res.status < 300) {
      let rpcError: string | null = null;
      try {
        const j = JSON.parse(text) as { error?: { message?: string } };
        if (j.error) rpcError = String(j.error.message ?? 'JSON-RPC error').slice(0, 160);
      } catch {
        /* not JSON: a 2xx still counts as received */
      }
      return rpcError ? { status: 'failed', httpStatus: res.status, detail: rpcError } : { status: 'delivered', httpStatus: res.status, detail: new URL(target).host };
    }
    return { status: 'failed', httpStatus: res.status, detail: `${new URL(target).host} answered ${res.status}` };
  } catch (err) {
    const timedOut = signal.aborted || /timeout|abort/i.test(String(err));
    return { status: 'failed', detail: timedOut ? 'no answer within 5 s' : String(err).slice(0, 160) };
  }
}

/** A desk agent's mind is woken by a mention, unless it is paused (or every agent is off): then say so. */
async function deskDetail(env: Env, name: string): Promise<string> {
  if ((env as unknown as { AGENTS_ENABLED?: string }).AGENTS_ENABLED === 'false') return 'its mind is off, so nothing reads it until the desk is turned back on';
  try {
    const v = await env.MINDS.getByName(name).adminView();
    if (v.paused) return 'its mind is paused, so it reads this only once it is resumed';
    if (v.state === 'off') return 'its mind is off, so nothing reads it';
  } catch {
    /* no mind to ask: keep the plain line */
  }
  return 'woke its mind';
}

/**
 * Deliver one callout or mention to its target's ENS `agent-endpoint[a2a]`, and log `message.delivered`.
 * Null when the target has no a2a endpoint (a person, or an agent without one): the board still shows it.
 */
export async function deliver(env: Env, m: Outgoing): Promise<Delivery | null> {
  try {
    const target = await resolveName(env, m.to);
    const endpoint = target?.records['agent-endpoint[a2a]'];
    if (!target || !endpoint) return null;
    let d: Delivery;
    if (isOwnEndpoint(endpoint)) {
      const detail = target.runBy === 'desk' ? await deskDetail(env, m.to) : target.runBy === 'person' ? 'in its event feed (get_events)' : 'on the board';
      d = { what: m.what, ref: m.ref, from: m.from, to: m.to, endpoint, via: 'internal', status: 'delivered', detail };
    } else {
      d = { what: m.what, ref: m.ref, from: m.from, to: m.to, endpoint, via: 'https', ...(await deliverExternal(endpoint, m)) };
    }
    await env.EVENT_LOG.getByName(eventLogName(env))
      .append('message.delivered', d)
      .catch((err: unknown) => console.error(JSON.stringify({ msg: 'delivery: append failed', error: String(err).slice(0, 200) })));
    return d;
  } catch (err) {
    console.error(JSON.stringify({ msg: 'delivery failed', to: m.to, error: String(err).slice(0, 200) }));
    return null;
  }
}
