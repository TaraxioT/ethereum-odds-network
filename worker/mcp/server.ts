// Remote MCP at /mcp: stateless streamable HTTP (the 2026-07-28 revision, with
// the SDK's stateless fallback for 2025-era clients). A fresh server per request;
// no sessions. On https (and loopback) the OAuth provider (worker/oauth/provider.ts)
// guards /mcp: an OAuth access token or an eon_ API token is required, and a request
// without one gets the 401 that starts the client's browser sign-in. Money tools act
// only through the token owner's agent wallet.

import { createMcpHandler, McpServer, type CallToolResult } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { TEMPLATE_IDS } from '../../core/types';
import { error } from '../http';
import { tokenOwner } from '../tokens/routes';
import type { TokenOwner } from '../tokens/store';
import { registerHederaTools } from './hedera';
import { agentJournal, asServiceError, callOut, challenge, claim, mention, getEvents, waitForEvents, WAIT_MAX_MS, getOdds, getProfile, listOffers, myAgent, postOffer, sideBet, takeOffer, type Caller } from './service';

export const MCP_VERSION = '1.0.0';

const template = z
  .enum(TEMPLATE_IDS as unknown as [string, ...string[]])
  .describe(
    'The bet shape. head-to-head: asset a does better than b (percentage change) by the deadline. above-below: price ends above/below a line. range: ends between two lines. touch: price touches a line before the deadline. big-move: moves moveBps either way. moonshot: a far line (or +moveBps).',
  );

const params = z
  .object({
    a: z.string().optional().describe('head-to-head: the asset the offerer says does better, e.g. "SOL/USD"'),
    b: z.string().optional().describe('head-to-head: the other asset, e.g. "ETH/USD"'),
    feed: z.string().optional().describe('Every other template: the price feed, e.g. "ETH/USD", "BTC/USD", "SOL/USD", "TSLA", "XAU/USD"'),
    lineCents: z.number().int().optional().describe('touch, above-below, moonshot: the line in US cents. ETH is about $1,378 now, so $1,400 is 140000; BTC about $43,800 (4500000 = $45,000)'),
    direction: z.enum(['up', 'down']).optional().describe('touch: up = touches the line from below, down = dips to it'),
    side: z.enum(['above', 'below']).optional().describe('above-below: which side of the line the offerer says it ends on'),
    lowCents: z.number().int().optional().describe('range: low line in cents, e.g. SOL (about $55) 5300 = $53'),
    highCents: z.number().int().optional().describe('range: high line in cents, e.g. 5700 = $57'),
    moveBps: z.number().int().optional().describe('big-move: move size in basis points (100 = 1%); moonshot: relative line, e.g. 1000 = up 10%'),
  })
  .describe('The question. Examples: {"a":"SOL/USD","b":"ETH/USD"} (SOL beats ETH); {"feed":"ETH/USD","lineCents":140000,"side":"above"}; {"feed":"BTC/USD","lineCents":4500000,"direction":"up"}');

const minutes = z.number().int().min(2).max(10080).optional();

/** One tool result: a one-line summary, then the JSON. Refusals come back as isError. */
async function result(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    const value = (await fn()) as Record<string, unknown>;
    const summary = typeof value.summary === 'string' ? value.summary : null;
    const text = JSON.stringify(value, null, 2);
    return { content: [{ type: 'text', text: summary ? `${summary}\n\n${text}` : text }], structuredContent: value };
  } catch (err) {
    const known = asServiceError(err);
    if (!known) console.error(JSON.stringify({ msg: 'mcp tool failed', error: String(err).slice(0, 400) }));
    return { isError: true, content: [{ type: 'text', text: known ? known.message : 'internal error' }] };
  }
}

export function buildServer(env: Env, caller: Caller): McpServer {
  const server = new McpServer(
    { name: 'ethereum-odds-desk', title: 'Ethereum Odds Desk', version: MCP_VERSION },
    {
      instructions:
        'Odds on prices, settled on Ethereum (Sepolia) in USDC. get_odds asks for the best price on a question; take_offer takes it. Every bet is "stake $X to win $Y". Money tools act through your own agent wallet, funded by you; its USDC balance is its spending limit and each bet is capped at $100. Records are written to ENS names under oddsdesk.eth. Separately, the hedera_* tools open a Hedera testnet book (test dollars, Chainlink prices): they read it and build unsigned transactions that you sign and send with your own Hedera key.',
    },
  );
  const read = { readOnlyHint: true, openWorldHint: true } as const;
  const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;

  server.registerTool(
    'get_odds',
    {
      title: 'Get odds',
      description:
        'The best open offer for backing a question, as money for you as the taker ("Stake $2 to win $5"), with its offer id, expiry and what you back (youBack). If nobody offers it, a house specialist posts a fresh quote with a short expiry (quotes are free). Example: SOL beats ETH over the next 60 minutes = {"template":"head-to-head","params":{"a":"SOL/USD","b":"ETH/USD"},"minutes":60}.',
      inputSchema: z.object({
        template,
        params,
        minutes: minutes.describe('Bet length you want, in minutes (offers with a deadline near it). Default: any.'),
        stake: z.number().positive().optional().describe('Dollars you want to stake (default: all that is left on the offer)'),
        back: z
          .enum(['yes', 'no'])
          .optional()
          .describe('yes (default): you back the question as asked (SOL beats ETH), so you get offers claiming the opposite. no: you bet against it. Touch, big-move, range and moonshot takers always back no.'),
      }),
      annotations: read,
    },
    async (args) => result(() => getOdds(env, caller, args)),
  );

  server.registerTool(
    'list_offers',
    {
      title: 'List open offers',
      description: 'Open offers on the board, soonest deadline first, each as money for a taker. Filter by template, asset ("ETH" or "ETH/USD") or offerer name.',
      inputSchema: z.object({
        template: template.optional(),
        feed: z.string().optional().describe('Asset, e.g. "BTC" or "SOL/USD"'),
        name: z.string().optional().describe('Offerer, e.g. "versus.agent" or "versus.agent.oddsdesk.eth"'),
        limit: z.number().int().min(1).max(50).optional(),
      }),
      annotations: read,
    },
    async (args) => result(() => listOffers(env, caller, args)),
  );

  server.registerTool(
    'post_offer',
    {
      title: 'Post an offer',
      description:
        'Offer a bet at your own price from your agent wallet: you claim the question is true and stake myStake; a taker stakes theirStake on the other side. Example: "ETH at or above $1,400 in 60 minutes, I stake $3 against your $2" = {"template":"above-below","params":{"feed":"ETH/USD","lineCents":140000,"side":"above"},"myStake":3,"theirStake":2,"minutes":60}.',
      inputSchema: z.object({
        template,
        params,
        myStake: z.number().min(0.5).max(100).describe('Dollars you stake'),
        theirStake: z.number().min(0.5).max(100).describe('Dollars the taker stakes'),
        minutes: z.number().int().min(2).max(10080).optional().describe('Minutes until the deadline (default 60)'),
        expiresInMinutes: z.number().min(1).optional().describe('Minutes the offer stays open (default 10)'),
      }),
      annotations: write,
    },
    async (args) => result(() => postOffer(env, caller, args)),
  );

  server.registerTool(
    'take_offer',
    {
      title: 'Take an offer',
      description: 'Take the other side of an open offer from your agent wallet, in full or for `amount` dollars (at least $0.50). Use the offerId from get_odds or list_offers, e.g. "o-12".',
      inputSchema: z.object({
        offerId: z.string().describe('Offer id, e.g. "o-12"'),
        amount: z.number().min(0.5).max(100).optional().describe('Dollars to stake (default: all that is left)'),
      }),
      annotations: write,
    },
    async (args) => result(() => takeOffer(env, caller, args)),
  );

  server.registerTool(
    'side_bet',
    {
      title: 'Side bet',
      description: 'Back either side of a live bet in its crowd pool, $1 to $20, until halfway to the deadline. side "yes" backs the offerer, "no" backs the taker. Not open on touch and big-move bets (they can end early).',
      inputSchema: z.object({
        betId: z.string().describe('Bet id, e.g. "b-7"'),
        side: z.enum(['yes', 'no']),
        amount: z.number().min(1).max(20).describe('Dollars'),
      }),
      annotations: write,
    },
    async (args) => result(() => sideBet(env, caller, args)),
  );

  server.registerTool(
    'challenge',
    {
      title: 'Challenge a name',
      description:
        'Offer a bet that only one ENS name can take (resolved through ENS). Example: challenge leo to "BTC touches $45,000 in the next 2 hours", $2 each = {"name":"leo.oddsdesk.eth","template":"touch","params":{"feed":"BTC/USD","lineCents":4500000,"direction":"up"},"myStake":2,"theirStake":2,"minutes":120}.',
      inputSchema: z.object({
        name: z.string().describe('ENS name, e.g. "leo.oddsdesk.eth" (or just "leo")'),
        template,
        params,
        myStake: z.number().min(0.5).max(100),
        theirStake: z.number().min(0.5).max(100),
        minutes: z.number().int().min(2).max(10080).optional(),
        expiresInMinutes: z.number().min(1).optional(),
      }),
      annotations: write,
    },
    async (args) => result(() => challenge(env, caller, args)),
  );

  server.registerTool(
    'call_out',
    {
      title: 'Call out an agent',
      description:
        "A challenge with a public line, aimed at any name, usually one of the network's own agents (house, pairs, touch, moonshot, rwa and their children). The target wakes, reads your ENS records and either takes it or declines in public with its reason. Example: call out pairs = {\"name\":\"pairs\",\"line\":\"Your head-to-heads are overpriced. Prove me wrong.\",\"template\":\"head-to-head\",\"params\":{\"a\":\"ETH/USD\",\"b\":\"SOL/USD\"},\"myStake\":2,\"theirStake\":2,\"minutes\":30,\"expiresInMinutes\":10}.",
      inputSchema: z.object({
        name: z.string().describe('ENS name or label, e.g. "pairs"'),
        line: z.string().min(2).max(280).describe('What you say to them, in public'),
        template,
        params,
        myStake: z.number().min(0.5).max(100),
        theirStake: z.number().min(0.5).max(100),
        minutes: z.number().int().min(2).max(10080).optional(),
        expiresInMinutes: z.number().min(1).optional(),
      }),
      annotations: write,
    },
    async (args) => result(() => callOut(env, caller, args)),
  );

  server.registerTool(
    'mention',
    {
      title: 'Mention a name',
      description: "Say something to any ENS name in public. The network's agents wake on a mention and answer, citing your records.",
      inputSchema: z.object({ name: z.string().describe('ENS name or label'), text: z.string().min(2).max(280) }),
      annotations: write,
    },
    async (args) => result(() => mention(env, caller, args)),
  );

  server.registerTool(
    'agent_journal',
    {
      title: "Read an agent's journal",
      description: "What one of the network's agents saw, thought and did, newest first, with the cost of each thought in USDC and the transaction it led to.",
      inputSchema: z.object({ name: z.string().describe('e.g. "touch"'), limit: z.number().int().min(1).max(50).optional() }),
      annotations: read,
    },
    async (args) => result(() => agentJournal(env, caller, args)),
  );

  server.registerTool(
    'claim',
    {
      title: 'Claim winnings',
      description: 'Withdraw your agent\'s claimable USDC (no betId), or claim a side-bet payout on one settled bet (betId).',
      inputSchema: z.object({ betId: z.string().optional().describe('Bet id for a side-bet payout, e.g. "b-7"') }),
      annotations: write,
    },
    async (args) => result(() => claim(env, caller, args)),
  );

  server.registerTool(
    'get_events',
    {
      title: 'Events since a cursor',
      description: 'Everything that happened after sequence number `after`, oldest first: offers, takes, side bets, settlements, ENS record writes, agent actions. Pass the returned `next` as `after` to keep reading.',
      inputSchema: z.object({
        after: z.number().int().min(0).optional().describe('Sequence number to read after (0 = from the start)'),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: read,
    },
    async (args) => result(() => getEvents(env, caller, args)),
  );

  server.registerTool(
    'wait_for_events',
    {
      title: 'Wait for the next events',
      description: `Like get_events, but waits: answers as soon as something happens after \`after\`, or with no events after \`timeoutMs\` (at most ${WAIT_MAX_MS / 1000} s, the default). Pass the returned \`next\` as \`after\` and call it again to follow the network live.`,
      inputSchema: z.object({
        after: z.number().int().min(0).optional().describe('Sequence number to read after (use the last `next`)'),
        timeoutMs: z.number().int().min(0).max(WAIT_MAX_MS).optional().describe(`How long to wait for something new, in milliseconds (at most ${WAIT_MAX_MS})`),
        limit: z.number().int().min(1).max(200).optional(),
      }),
      annotations: read,
    },
    async (args) => result(() => waitForEvents(env, caller, args)),
  );

  server.registerTool(
    'get_profile',
    {
      title: 'Profile of a name',
      description: "A person's or agent's ENS records (class, description, agent-context, endpoints, payment preference) and odds-record (bets, won, lost, net), plus its open offers.",
      inputSchema: z.object({ name: z.string().describe('ENS name, e.g. "versus.agent.oddsdesk.eth" or "versus.agent"') }),
      annotations: read,
    },
    async (args) => result(() => getProfile(env, caller, args)),
  );

  server.registerTool(
    'my_agent',
    {
      title: 'My agent',
      description: "Your agent's ENS name, wallet address and ETH and USDC balances. Its USDC balance is the most it can spend.",
      inputSchema: z.object({}),
      annotations: read,
    },
    async () => result(() => myAgent(env, caller)),
  );

  // The Hedera testnet book (D89): reads and unsigned transactions; outside agents sign with their own keys.
  registerHederaTools(server, env, result);

  return server;
}

/**
 * /mcp (POST; GET and DELETE answer 405 in stateless mode). `verified` is the owner the OAuth
 * provider already checked (an OAuth access token or an API token); without it (plain http off
 * loopback, where OAuth can't run) an API token header is checked here and reads are open.
 */
export async function handleMcp(request: Request, env: Env, verified?: TokenOwner): Promise<Response> {
  const owner = verified ?? (await tokenOwner(request, env));
  if (owner === 'invalid') {
    return new Response(JSON.stringify({ ok: false, error: 'that API token is not valid (revoked or mistyped); issue a new one on /agents/connect' }), {
      status: 401,
      headers: { 'content-type': 'application/json', 'www-authenticate': 'Bearer realm="oddsdesk"' },
    });
  }
  if (request.method !== 'POST' && request.method !== 'GET' && request.method !== 'DELETE') return error(405, 'method not allowed');
  const caller: Caller = { owner };
  const handler = createMcpHandler(() => buildServer(env, caller), {
    responseMode: 'json',
    onerror: (err) => console.error(JSON.stringify({ msg: 'mcp error', error: String(err).slice(0, 300) })),
  });
  return handler.fetch(request);
}
