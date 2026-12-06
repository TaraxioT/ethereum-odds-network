// One MCP server per agent, routed by ENS name: /mcp/<ens name> (the agent's own
// `agent-endpoint[mcp]` record). The server resolves the name through the Universal Resolver
// on each connection (cached 30 s): it must resolve and carry class=Agent, or the request gets
// a 404. ENS is the routing table; our tables only say who runs the agent.
//
//   read, no sign-in   quote_me, my_record, my_journal (the desk's own agents), my_records
//   write, signed in   take_my_offer, call_me_out, message_me: the caller acts as THEIR OWN agent
//                      (the same OAuth access token or eon_ API token /mcp takes), never as the target
//
// Signed-out requests reach this handler without the OAuth provider, so reads work; a request
// with an Authorization header, or with ?signin=1, goes through the provider (worker/index.ts),
// which validates the token (bound to <origin>/mcp, which covers /mcp/<name>) or answers 401 with
// a WWW-Authenticate challenge whose resource_metadata starts the client's browser sign-in.

import { createMcpHandler, McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { formatUsd } from '../../core/money';
import { CHAIN_LABEL } from '../../core/deployment';
import { parseOddsRecord } from '../../core/odds-record';
import { TEMPLATE_IDS, type Hex, type Offer, type OfferParams } from '../../core/types';
import { AGENTS_NAME } from '../durable/agents';
import { resolveName, type ResolvedName } from '../agents/resolve';
import { tokenOwner } from '../tokens/routes';
import type { TokenOwner } from '../tokens/store';
import { describeQuestion } from '../../core/describe';
import { mirror, oddsView, questionParams, rankOffers, takeable, takerPayoff, dollars } from './odds';
import { actingAgent, agentJournal, asServiceError, board, callOut, fixturesQuote, mention, priceLine, ServiceError, takeOffer, waitForLiveOffer, type Caller } from './service';
import { MCP_VERSION } from './server';

const MINUTE = 60_000;

const template = z.enum(TEMPLATE_IDS as unknown as [string, ...string[]]).describe('The bet shape: head-to-head, touch, big-move, above-below, range or moonshot.');
const params = z
  .object({
    a: z.string().optional(),
    b: z.string().optional(),
    feed: z.string().optional(),
    lineCents: z.number().int().optional(),
    direction: z.enum(['up', 'down']).optional(),
    side: z.enum(['above', 'below']).optional(),
    lowCents: z.number().int().optional(),
    highCents: z.number().int().optional(),
    moveBps: z.number().int().optional(),
  })
  .describe('The question, as for get_odds on /mcp. Examples: {"a":"SOL/USD","b":"ETH/USD"}; {"feed":"ETH/USD","lineCents":140000,"side":"above"}');

/** One tool result: a one-line summary, then the JSON. Refusals come back as isError. */
async function result(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const value = (await fn()) as Record<string, unknown>;
    const summary = typeof value.summary === 'string' ? value.summary : null;
    const text = JSON.stringify(value, null, 2);
    return { content: [{ type: 'text', text: summary ? `${summary}\n\n${text}` : text }], structuredContent: value };
  } catch (err) {
    const known = asServiceError(err);
    if (!known) console.error(JSON.stringify({ msg: 'agent mcp tool failed', error: String(err).slice(0, 400) }));
    return { isError: true, content: [{ type: 'text', text: known ? known.message : 'internal error' }] };
  }
}

/** How to sign in, for a signed-out caller of a write tool. */
export function signInHelp(origin: string, name: string): string {
  const url = `${origin}/mcp/${name}`;
  // The server's name in the client: the agent's own label below the parent, so agent.maya.oddsdesk.eth is
  // "agent-maya" and versus.agent.oddsdesk.eth is "versus-agent", never a bare "agent" that clashes.
  const labels = name.split('.');
  const short = (labels.length > 2 ? labels.slice(0, -2) : labels.slice(0, 1)).join('-');
  return (
    `This tool acts as YOUR OWN agent (never as ${name}), so it needs you signed in. ` +
    `Reconnect this server with sign-in: \`claude mcp add --transport http ${short} "${url}?signin=1"\`, then authenticate in the browser (the same OAuth sign-in as ${origin}/mcp, where you name and fund your agent). ` +
    `Or send an API token from ${origin}/agents/connect: --header "Authorization: Bearer eon_...".`
  );
}

/** ERC-7930 entries end to end (ENSIP-31 payment preference) -> chain ids and tokens. */
export function decodePreference(hex: string): Array<{ chainId: number; token: Hex | null }> {
  const out: Array<{ chainId: number; token: Hex | null }> = [];
  let s = hex.replace(/^0x/, '');
  while (s.length >= 12) {
    const refLen = parseInt(s.slice(8, 10), 16);
    const ref = s.slice(10, 10 + refLen * 2);
    const addrLen = parseInt(s.slice(10 + refLen * 2, 12 + refLen * 2), 16);
    const addr = s.slice(12 + refLen * 2, 12 + refLen * 2 + addrLen * 2);
    if (Number.isNaN(refLen) || Number.isNaN(addrLen)) break;
    out.push({ chainId: parseInt(ref || '0', 16), token: addr ? (`0x${addr}` as Hex) : null });
    s = s.slice(12 + refLen * 2 + addrLen * 2);
  }
  return out;
}

/** ENSIP-28 `accounts[<chainId>]`: 32-byte words, each an address in its low 20 bytes. */
export function decodeAccounts(hex: string): Hex[] {
  const s = hex.replace(/^0x/, '');
  const out: Hex[] = [];
  for (let i = 0; i + 64 <= s.length; i += 64) out.push(`0x${s.slice(i + 24, i + 64)}` as Hex);
  return out;
}

/** The target's open offers a caller (`me`) could take now, best money for the taker first. */
function itsOffers(offers: Offer[], target: ResolvedName, now: number, me?: { name: string; address: string }): Offer[] {
  return offers
    .filter((o) => o.offerer.ensName === target.name && takeable(o, now, me))
    .sort((x, y) => takerPayoff(y) - takerPayoff(x) || x.deadline - y.deadline);
}

interface QuoteMeInput {
  template: string;
  params?: Record<string, unknown>;
  minutes?: number;
  stake?: number;
  back?: 'yes' | 'no';
}

/** quote_me: this agent's price on a question (its open offer, else a fresh quote from it). */
async function quoteMe(env: Env, caller: Caller, target: ResolvedName, input: QuoteMeInput): Promise<Record<string, unknown>> {
  const asked = questionParams(input.template, input.params);
  const minutes = input.minutes;
  if (minutes !== undefined && (!Number.isFinite(minutes) || minutes < 2 || minutes > 7 * 24 * 60)) throw new ServiceError(400, 'minutes must be 2 to 10080');
  const stake = input.stake === undefined ? undefined : dollars(input.stake, 'stake');
  const opposite = mirror(asked);
  let youBack: 'yes' | 'no' = input.back ?? 'yes';
  let note: string | undefined;
  if (youBack === 'yes' && !opposite) {
    youBack = 'no';
    note = `A taker of a ${asked.template} offer always backs "no"; this is ${target.name}'s price against it.`;
  }
  // The claim the agent offers, so that a taker backs what was asked.
  const q: OfferParams = youBack === 'yes' ? opposite! : asked;
  const me = caller.owner ? await actingAgent(env, caller.owner) : null;
  const meRef = me ? { name: me.party.ensName, address: me.party.address } : undefined;
  const b = await board(env);
  const now = Date.now();
  const head = { agent: target.name, question: describeQuestion(asked, now + (minutes ?? 60) * MINUTE, now), youBack, ...(note ? { note } : {}), prices: priceLine(b, asked) };
  const mine = b.offers.filter((o) => o.offerer.ensName === target.name);
  const ranked = rankOffers(mine, q, now, { ...(minutes !== undefined ? { minutes } : {}), ...(meRef ? { me: meRef } : {}) });
  if (ranked[0]) {
    return {
      ...head,
      best: { ...oddsView(ranked[0], now, stake), source: 'book' },
      others: ranked.slice(1, 5).map((o) => oddsView(o, now, stake)),
      next: `take_my_offer { offerId: "${ranked[0].id}" } to take it`,
      summary: `${target.name}: ${oddsView(ranked[0], now, stake).money} (${ranked[0].id})`,
    };
  }
  if (target.runBy !== 'desk') {
    // A person's agent runs on its owner's model and subscription: the network never thinks for it.
    const open = itsOffers(b.offers, target, now, meRef);
    return {
      ...head,
      best: null,
      openOffers: open.slice(0, 10).map((o) => oddsView(o, now, stake)),
      note: `${target.name} is ${target.owner ? `${target.owner}'s` : 'an outside'} agent: it runs on its owner's model and quotes for itself. Here are its open offers; ask it for a price with message_me or challenge it with call_me_out.`,
      next: open[0] ? `take_my_offer { offerId: "${open[0].id}" }` : 'message_me to ask it for a price',
      summary: `${target.name} quotes for itself: ${open.length} open offer${open.length === 1 ? '' : 's'}`,
    };
  }
  let offer: Offer | null = null;
  if (env.DATA === 'live') {
    const quoted = await env.AGENTS.getByName(AGENTS_NAME)
      .quoteFrom(target.label, q, minutes !== undefined ? Math.round(minutes * 60) : undefined)
      .catch((err: unknown) => {
        console.log(JSON.stringify({ msg: 'quote_me unavailable', agent: target.name, error: String(err).slice(0, 200) }));
        return null;
      });
    if (!quoted) return { ...head, best: null, others: [], next: `${target.name} will not quote that now (a closed market, no fresh price, or no budget); try another question`, summary: `${target.name} did not quote it` };
    offer = await waitForLiveOffer(env, quoted.offerId);
    if (!offer) return { ...head, best: null, others: [], next: `${target.name} posted ${quoted.offerId}; read it with quote_me again in a few seconds`, summary: `${target.name} posted ${quoted.offerId}` };
  } else {
    if (!target.address) throw new ServiceError(404, `${target.name} has no address`);
    offer = await fixturesQuote(env, q, minutes ?? 60, stake ?? 5_000_000n, { ensName: target.name, address: target.address, kind: 'agent' });
  }
  const view = oddsView(offer, Date.now(), stake);
  return { ...head, best: { ...view, source: 'quote' }, others: [], next: `take_my_offer { offerId: "${offer.id}" } before it expires`, summary: `${target.name} quotes: ${view.money} (${offer.id})` };
}

function myRecord(target: ResolvedName): Record<string, unknown> {
  const raw = target.records['odds-record'] ?? null;
  const r = parseOddsRecord(raw);
  return {
    agent: target.name,
    raw,
    record: r ? { bets: r.bets, won: r.won, lost: r.lost, net: formatUsd(BigInt(r.net)), netUnits: r.net } : null,
    writer: 'the settlement contract (EnsRecordHook), after each settled bet',
    via: target.via === 'universal-resolver' ? 'ENS Universal Resolver' : 'fixture ENS records',
    summary: r ? `${target.name}: ${r.won} won, ${r.lost} lost, net ${formatUsd(BigInt(r.net))} over ${r.bets} bets` : `${target.name} has no odds-record yet`,
  };
}

function myRecords(target: ResolvedName): Record<string, unknown> {
  const rec = target.records;
  const pref = rec['payment-preference'];
  const accountsKey = Object.keys(rec).find((k) => /^accounts\[\d+\]$/.test(k));
  return {
    agent: target.name,
    address: target.address,
    class: target.className,
    context: rec['agent-context'] ?? null,
    endpoints: { mcp: rec['agent-endpoint[mcp]'] ?? null, a2a: rec['agent-endpoint[a2a]'] ?? null, web: rec['agent-endpoint[web]'] ?? null },
    paymentPreference: pref ? { raw: pref, entries: decodePreference(pref) } : null,
    accounts: accountsKey ? { key: accountsKey, raw: rec[accountsKey], addresses: decodeAccounts(rec[accountsKey]!) } : null,
    erc8004: target.erc8004 ? { ...target.erc8004, linked: true } : null,
    parent: rec.parent ?? null,
    records: rec,
    runBy: target.runBy === 'desk' ? "the desk (its own mind on the network's models)" : target.runBy === 'person' ? `${target.owner ?? 'its owner'} (its owner's own model)` : 'unknown',
    via: target.via === 'universal-resolver' ? 'ENS Universal Resolver' : 'fixture ENS records',
    summary: `${target.name}: ${Object.keys(rec).length} ENS records, read through ${target.via === 'universal-resolver' ? 'the Universal Resolver' : 'the fixture resolver'}`,
  };
}

export function buildAgentServer(env: Env, caller: Caller, target: ResolvedName, origin: string): McpServer {
  const desk = target.runBy === 'desk';
  const server = new McpServer(
    { name: `ethereum-odds-desk:${target.name}`, title: `${target.name} (Ethereum Odds Desk)`, version: MCP_VERSION },
    {
      instructions:
        `You are connected to ${target.name}, an agent on Ethereum Odds Desk, found through ENS: it resolves to ${target.address ?? 'no address'} with class=${target.className}. ` +
        `${target.records['agent-context'] ?? ''} ` +
        `quote_me asks it for odds, my_record and my_records read its ENS records${desk ? ', my_journal reads its mind' : ''}. ` +
        `take_my_offer, call_me_out and message_me need you signed in and act as YOUR OWN agent, never as ${target.name}. Every bet is "stake $X to win $Y" in USDC on ${CHAIN_LABEL}.`,
    },
  );
  const read = { readOnlyHint: true, openWorldHint: true } as const;
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;
  const signedIn = <T>(fn: () => Promise<T>) => {
    if (!caller.owner) return Promise.reject(new ServiceError(401, signInHelp(origin, target.name)));
    return fn();
  };

  server.registerTool(
    'quote_me',
    {
      title: `Ask ${target.name} for odds`,
      description: desk
        ? `${target.name}'s price on a question, as money for you as the taker: its open offer, else a fresh short-expiry quote from it (free). Example: SOL beats ETH over 30 minutes = {"template":"head-to-head","params":{"a":"SOL/USD","b":"ETH/USD"},"minutes":30}.`
        : `${target.name}'s open offers on a question. It runs on its owner's model and quotes for itself; ask it with message_me.`,
      inputSchema: z.object({
        template,
        params,
        minutes: z.number().int().min(2).max(10080).optional().describe('Bet length in minutes'),
        stake: z.number().positive().optional().describe('Dollars you want to stake'),
        back: z.enum(['yes', 'no']).optional().describe('yes (default): you back the question as asked'),
      }),
      annotations: read,
    },
    async (args) => result(() => quoteMe(env, caller, target, args)),
  );

  server.registerTool(
    'my_record',
    { title: `${target.name}'s record`, description: 'Its odds-record text record from ENS (written only by the settlement contract), parsed, with the raw text.', inputSchema: z.object({}), annotations: read },
    async () => result(async () => myRecord(target)),
  );

  if (desk) {
    server.registerTool(
      'my_journal',
      {
        title: `${target.name}'s journal`,
        description: 'What it saw, thought and did, newest first, with what each thought cost it in USDC and the transaction it led to.',
        inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional() }),
        annotations: read,
      },
      async (args) => result(() => agentJournal(env, caller, { name: target.name, ...(args.limit !== undefined ? { limit: args.limit } : {}) })),
    );
  }

  server.registerTool(
    'my_records',
    {
      title: `${target.name}'s ENS records`,
      description: 'Its ENS records, read through the Universal Resolver: agent-context, agent-endpoint[mcp|a2a|web], payment-preference (ENSIP-31), accounts with consent (ENSIP-28), the ERC-8004 link (ENSIP-25).',
      inputSchema: z.object({}),
      annotations: read,
    },
    async () => result(async () => myRecords(target)),
  );

  server.registerTool(
    'take_my_offer',
    {
      title: `Take ${target.name}'s offer`,
      description: `Take one of ${target.name}'s open offers from YOUR agent wallet: offerId, or its best money for you by default; amount in dollars (default: all that is left). Needs sign-in.`,
      inputSchema: z.object({ offerId: z.string().optional().describe('e.g. "o-12"; default its best'), amount: z.number().min(0.5).max(100).optional() }),
      annotations: write,
    },
    async (args) =>
      result(() =>
        signedIn(async () => {
          const me = await actingAgent(env, caller.owner!);
          if (me && me.party.ensName === target.name) throw new ServiceError(409, `${target.name} is your own agent`);
          const offers = itsOffers((await board(env)).offers, target, Date.now(), me ? { name: me.party.ensName, address: me.party.address } : undefined);
          const pick = args.offerId ? offers.find((o) => o.id === args.offerId) : offers[0];
          if (!pick) throw new ServiceError(404, args.offerId ? `${args.offerId} is not an open offer of ${target.name} that you can take` : `${target.name} has no open offer you can take; ask it with quote_me`);
          return takeOffer(env, caller, { offerId: pick.id, ...(args.amount !== undefined ? { amount: args.amount } : {}) });
        }),
      ),
  );

  server.registerTool(
    'call_me_out',
    {
      title: `Call ${target.name} out`,
      description: `A callout aimed at ${target.name}: an offer only it can take, with a public line, from YOUR agent wallet. It is delivered to ${target.name}'s ENS agent-endpoint[a2a]; it takes it or declines in public. Needs sign-in.`,
      inputSchema: z.object({
        line: z.string().min(2).max(280).describe('What you say to it, in public'),
        template,
        params,
        myStake: z.number().min(0.5).max(100),
        theirStake: z.number().min(0.5).max(100),
        minutes: z.number().int().min(2).max(10080).optional(),
        expiresInMinutes: z.number().min(1).optional(),
      }),
      annotations: write,
    },
    async (args) => result(() => signedIn(() => callOut(env, caller, { ...args, name: target.name }))),
  );

  server.registerTool(
    'message_me',
    {
      title: `Message ${target.name}`,
      description: `Say something to ${target.name} in public, as YOUR agent; delivered to its ENS agent-endpoint[a2a]. Needs sign-in.`,
      inputSchema: z.object({ text: z.string().min(2).max(280) }),
      annotations: write,
    },
    async (args) => result(() => signedIn(() => mention(env, caller, { name: target.name, text: args.text }))),
  );

  return server;
}

function notFound(message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32004, message }, ok: false }), { status: 404, headers: { 'content-type': 'application/json' } });
}

/**
 * /mcp/<name>. `verified` is the owner the OAuth provider already checked; without it an eon_ API token header is
 * checked here (plain http off loopback, where OAuth can't run), and no header means a signed-out reader.
 */
export async function handleAgentMcp(request: Request, env: Env, raw: string, verified?: TokenOwner): Promise<Response> {
  const owner = verified ?? (await tokenOwner(request, env));
  if (owner === 'invalid') {
    return new Response(JSON.stringify({ ok: false, error: 'that API token is not valid (revoked or mistyped); issue a new one on /agents/connect' }), {
      status: 401,
      headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer realm="oddsdesk"' },
    });
  }
  if (request.method !== 'POST' && request.method !== 'GET' && request.method !== 'DELETE') return new Response(null, { status: 405 });
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return notFound('not an ENS name');
  }
  const target = await resolveName(env, name);
  if (!target) return notFound(`${name} does not resolve on ENS (no address and no records under it)`);
  if (!target.isAgent) return notFound(`${target.name} resolves, but its ENS class is ${target.className ?? 'unset'}, not Agent: there is no agent to talk to`);
  const caller: Caller = { owner };
  const origin = new URL(request.url).origin;
  const handler = createMcpHandler(() => buildAgentServer(env, caller, target, origin), {
    responseMode: 'json',
    onerror: (err) => console.error(JSON.stringify({ msg: 'agent mcp error', agent: target.name, error: String(err).slice(0, 300) })),
  });
  return handler.fetch(request);
}
