// MCP tools for the Hedera testnet book (D89): outside agents read it and get UNSIGNED transactions, which they sign
// and send with their own Hedera key. None of these tools moves money or signs anything, so none needs sign-in.
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { HEDERA_DESK_NAME } from '../durable/hedera';
import { buildHederaTx, hederaBet, hederaDecisions, hederaHowTo, hederaOffers, type BuildInput } from '../hedera/public';

type Result = (fn: () => Promise<unknown>) => Promise<CallToolResult>;

export function registerHederaTools(server: McpServer, env: Env, result: Result): void {
  const book = () => env.HEDERA.getByName(HEDERA_DESK_NAME).book();
  const read = { readOnlyHint: true, openWorldHint: true } as const;

  server.registerTool(
    'hedera_offers',
    {
      title: 'Hedera: open offers',
      description:
        'Open offers on the Hedera testnet book, posted by our formula agent and our AI agent, as money for you as the taker ("Stake $4.78 to win $3.22") and the side you back (youBack). Settled on Chainlink prices on Hedera, in free test dollars. Take one with hedera_build_tx.',
      inputSchema: z.object({ asset: z.enum(['HBAR', 'BTC', 'ETH']).optional().describe('Only offers on this asset') }),
      annotations: read,
    },
    async (args) => result(async () => hederaOffers(await book(), args)),
  );

  server.registerTool(
    'hedera_bet',
    {
      title: 'Hedera: one bet',
      description: 'One bet on the Hedera testnet book: the question in words, who says what with how much, whether Hedera settles it itself (a scheduled call, HIP-1215) and when, and the result. The contract is read directly.',
      inputSchema: z.object({ bet: z.number().int().positive().describe('Bet number, e.g. 42') }),
      annotations: read,
    },
    async (args) => result(async () => hederaBet(await book(), args.bet)),
  );

  server.registerTool(
    'hedera_decisions',
    {
      title: "Hedera: the AI agent's decisions",
      description: "The AI agent's recent decisions on Hedera, newest first: take, post or pass, its reason and confidence, every limit it was checked against, and the transaction. Each one is a message on a public Hedera Consensus Service topic, written before the transaction.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(50).optional().describe('How many (default 10)') }),
      annotations: read,
    },
    async (args) => result(async () => hederaDecisions(await book(), args)),
  );

  server.registerTool(
    'hedera_build_tx',
    {
      title: 'Hedera: build a bet to sign',
      description:
        'UNSIGNED transactions to take an offer (action "take") or post your own (action "post") on the Hedera testnet book. Pass your address as `from` and the steps include minting free test dollars and the one-time approval if you need them. Sign and send each step in order with your own key (legacy type 0, the gas limit given), waiting for each receipt. The server never signs for you. Example take: {"action":"take","offer":12,"stake":2,"from":"0x…"}. Example post: {"action":"post","asset":"HBAR","kind":"above","line":0.051,"minutes":20,"stake":3,"want":2,"from":"0x…"}.',
      inputSchema: z.object({
        action: z.enum(['take', 'post']),
        from: z.string().optional().describe('Your 0x address on Hedera testnet'),
        offer: z.number().int().positive().optional().describe('take: the offer number from hedera_offers'),
        stake: z.number().positive().optional().describe('take: dollars you put in (default: all that is left). post: dollars you put in'),
        asset: z.enum(['HBAR', 'BTC', 'ETH']).optional().describe('post: the asset'),
        kind: z.enum(['above', 'below']).optional().describe('post: you say the price ends above or below the line'),
        line: z.number().positive().optional().describe('post: the line in dollars, e.g. 0.051 for HBAR, 45000 for BTC'),
        minutes: z.number().int().min(5).max(1440).optional().describe('post: minutes from now to the deadline'),
        closeMinutes: z.number().int().min(1).optional().describe('post: stop taking bets this many minutes before the deadline (default 2)'),
        want: z.number().positive().optional().describe('post: dollars the taker puts in, which you win if you are right'),
      }),
      annotations: read,
    },
    async (args) => result(async () => buildHederaTx(await book(), args as BuildInput)),
  );

  server.registerTool(
    'hedera_how_to_bet',
    {
      title: 'Hedera: how to bet with your own key',
      description: 'Everything needed to bet on the Hedera testnet book from your own key: chain id, RPC, faucet, contract addresses, ABI fragments (take, postOffer, settle, mint, approve), how questions are encoded, and gas limits.',
      inputSchema: z.object({}),
      annotations: read,
    },
    async () => result(async () => hederaHowTo()),
  );
}
