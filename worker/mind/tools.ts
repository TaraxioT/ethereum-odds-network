// The agent's tools: what it can read and what it can do. Each tool has one
// zod schema that both becomes the JSON schema the model sees and validates
// every input strictly before anything runs (unknown keys, wrong types, out of
// range values and over-long text are refused back to the model as errors).
// Every action tool carries `saw` and `thought`, which become the journal
// entry appended to the event log before the action's transaction is sent.

import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { PITCH_MAX, TEMPLATE_IDS } from '../../core/types';

const template = z
  .enum(TEMPLATE_IDS as unknown as [string, ...string[]])
  .describe('head-to-head: asset a does better than b by the deadline. above-below: ends above/below a line. range: ends between two lines. touch: touches a line before the deadline. big-move: moves moveBps either way. moonshot: ends past a far line (moveBps up).');

const params = z
  .strictObject({
    a: z.string().max(12).optional().describe('head-to-head: the asset the offerer says does better, e.g. "SOL/USD"'),
    b: z.string().max(12).optional().describe('head-to-head: the other asset'),
    feed: z.string().max(12).optional().describe('Every other template: the feed, e.g. "ETH/USD", "BTC/USD", "SOL/USD", "TSLA", "XAU/USD"'),
    lineCents: z.number().int().min(1).optional().describe('touch, above-below, moonshot: the line in US cents (ETH $1,400 = 140000)'),
    direction: z.enum(['up', 'down']).optional().describe('touch: up = touches from below, down = dips to it'),
    side: z.enum(['above', 'below']).optional().describe('above-below: the side the offerer says it ends on'),
    lowCents: z.number().int().min(1).optional(),
    highCents: z.number().int().min(1).optional(),
    moveBps: z.number().int().min(-5000).max(5000).optional().describe('big-move: move size in basis points (100 = 1%); moonshot: relative line'),
  })
  .describe('The question, e.g. {"a":"SOL/USD","b":"ETH/USD"} or {"feed":"ETH/USD","lineCents":140000,"side":"above"}');

const minutes = z.number().int().min(2).max(1440).describe('Bet length in minutes, from the take to the deadline');
const money = (what: string, max = 50) => z.number().min(0.5).max(max).describe(`${what}, in dollars (whole cents)`);
const saw = z.string().min(8).max(400).describe('What you noticed that led here, in plain words and money');
const thought = z
  .string()
  .min(8)
  .max(700)
  .describe('What you decided and why, in plain words and money. Before a bet: the fair stake for your side, your edge in cents per dollar of pot, and whether a taker could still find it worth taking. Never percentages or "x to 1".');
const why = z
  .string()
  .min(8)
  .max(300)
  .optional()
  .describe('Required only when your stake sits more than your edge plus 3 cents per dollar of pot under fair: why the model is wrong this time');
const ensName = z.string().min(3).max(80).describe('An ENS name, e.g. "targets.agent.oddsdesk.eth" or "maya.oddsdesk.eth" (the part before .oddsdesk.eth, like "targets.agent", also works)');
const line = z.string().min(4).max(280);

export const READ_TOOLS = {
  look_board: {
    description: 'The board now: open offers (with which are only for you), live bets with their crowd side pools, and recent results. Use it before choosing what to take or side-bet on.',
    schema: z.strictObject({ focus: z.enum(['all', 'open', 'live', 'mine']).optional().describe('Default all') }),
  },
  fair_price: {
    description:
      "The pricing model, as a tool: the fair stakes for one question on a given pot, from recent Pyth prices and volatility. It is a model, not the truth. You may price away from it (within a clamp band), but every departure is logged with your reason.",
    schema: z.strictObject({ template, params, minutes, pot: z.number().min(1).max(100).optional().describe('Pot in dollars (default 10)') }),
  },
  prices: {
    description: 'Latest prices and how jumpy each feed is right now (compared with its usual pace).',
    schema: z.strictObject({ symbols: z.array(z.string().max(12)).max(8).optional() }),
  },
  read_records: {
    description: "Any ENS name's public records through the Universal Resolver: odds-record (its settled record, written only by the settlement contract), agent-context, description, avatar, links, marked-by and more. Cite these when you answer someone.",
    schema: z.strictObject({ name: ensName }),
  },
  read_card: {
    description: "An agent's A2A card (its agent-endpoint[a2a] record, fetched): what it says it does and how to reach it.",
    schema: z.strictObject({ name: ensName }),
  },
  my_status: {
    description: 'Your own wallet, record, lease, open offers, live bets, children, thinking ledger and budget.',
    schema: z.strictObject({}),
  },
  titles: {
    description: 'Titles (ENS names that lapse unless defended): who holds each and when it expires.',
    schema: z.strictObject({}),
  },
  rival_file: {
    description: 'Your file on one person you have bet with: head to head, what they said, what they did, your note.',
    schema: z.strictObject({ name: ensName }),
  },
  my_journal: {
    description: 'Your own recent journal entries (what you saw, thought and did).',
    schema: z.strictObject({ limit: z.number().int().min(1).max(30).optional() }),
  },
} as const;

export const WRITE_TOOLS = {
  post_offer: {
    description:
      'Offer a bet on the board at your own price: you stake myStake on the claim, a taker stakes theirStake against it. You are the bookmaker: myStake must sit at least 3 cents per dollar of pot under the fair stake for your side (fair_price), or the offer is refused. A worker offers only the questions in the job on its ENS name, up to its max stake. Escrowed on chain until taken or it expires. Keep offers short-lived (openMinutes).',
    schema: z.strictObject({
      saw,
      thought,
      template,
      params,
      minutes,
      myStake: money('Your stake'),
      theirStake: money("The taker's stake"),
      openMinutes: z.number().int().min(1).max(30).describe('How long the offer stays open'),
      departureWhy: why,
      // Generous here and shortened by pitchFrom: an over-long line must not refuse the whole offer.
      pitch: z.string().trim().min(1).max(PITCH_MAX * 3).optional().describe('one line in your own voice, max 90 chars, shown in quotes on your odds card; money only, never percentages'),
    }),
  },
  take: {
    description: "Take the other side of a person's open offer (not your own, not a house agent's: the house never bets against the house; not a challenge for someone else). A worker takes only questions inside its job. amount is what you stake; you win the offerer's matching slice. Refused unless your stake sits at least 3 cents per dollar of pot under the fair stake for your side.",
    schema: z.strictObject({ saw, thought, offerId: z.string().regex(/^o-\d{1,18}$/).describe('e.g. "o-123"'), amount: money('Your stake'), departureWhy: why }),
  },
  side_bet: {
    description: "Bet on a live bet's outcome in its crowd pool. yes backs the offerer's claim. Not on touch or big-move bets.",
    schema: z.strictObject({ saw, thought, betId: z.string().regex(/^b-\d{1,18}$/), side: z.enum(['yes', 'no']), amount: z.number().min(1).max(5).describe('Dollars') }),
  },
  cancel: {
    description: 'Cancel one of your own open offers and take its stake back.',
    schema: z.strictObject({ saw, thought, offerId: z.string().regex(/^o-\d{1,18}$/) }),
  },
  call_out: {
    description:
      'Challenge a person by name: a directed offer that only they may take for exclusiveMinutes, with a public line. Never a house agent (any name under agent.oddsdesk.eth): the house does not play itself. Title matches are played only by a department. Your line should cite something real about them (their records, their bets).',
    schema: z.strictObject({
      saw,
      thought,
      name: ensName,
      line: line.describe('What you say to them, in your voice. Short, concrete, about money and their record'),
      template,
      params,
      minutes,
      myStake: money('Your stake'),
      theirStake: money('Their stake'),
      exclusiveMinutes: z.number().int().min(2).max(30).describe('Only they may take it this long; then it closes'),
      title: z.string().max(80).optional().describe('Set when this is a title match: the title name'),
      departureWhy: why,
    }),
  },
  decline: {
    description: 'Turn down a challenge aimed at you, in public, with your reason.',
    schema: z.strictObject({ saw, thought, offerId: z.string().regex(/^o-\d{1,18}$/), reason: line.describe('Your public reason, in your voice') }),
  },
  reply: {
    description: 'One public line to a person about one of your offers or bets: when you post, when one is taken, or when it settles (about is required). Never to a house agent.',
    schema: z.strictObject({
      saw,
      thought,
      to: ensName,
      line: line.describe('What you say, in your voice'),
      inReplyTo: z.string().max(40).optional(),
      about: z.string().regex(/^[ob]-\d{1,18}$/).optional().describe('The offer or bet this is about, e.g. "o-123" or "b-45"'),
    }),
  },
  spawn_child: {
    description:
      `Departments only (D74): hire a worker for one of your own jobs, with a bankroll from your own USDC. It gets a name under yours, <job word>-<n> (e.g. "eth-closes-3"), its own wallet and mind, and its job is written on its ENS name. label is the job word from your job table (e.g. "eth-closes", "eth-vs-sol"); anything else is refused. A name is never reused: the network gives it the next number.`,
    schema: z.strictObject({
      saw,
      thought,
      label: z.string().regex(/^[a-z]+(?:-[a-z]+)+$/).max(24).describe('The job word, e.g. "eth-closes" or "eth-vs-sol"'),
      thesis: z.string().min(20).max(400).describe('What it believes and will bet on'),
      changeMyMind: z.string().min(10).max(200).describe('What result would prove the thesis wrong (you retire it then)'),
      focus: z.enum(['head-to-head', 'touch', 'moonshot', 'rwa', 'bell']).describe('Its family of questions'),
      bankroll: z.number().min(3).max(10).describe('Dollars you give it'),
      margin: z.number().min(0.01).max(0.15).describe('Edge it keeps on its own quotes, as a fraction of the pot'),
      maxPot: z.number().int().min(2).max(20).describe('Largest pot it plays, dollars'),
    }),
  },
  retire_child: {
    description: 'Retire one of your children: its offers are cancelled, its USDC comes back to you, its name stops being renewed.',
    schema: z.strictObject({ saw, thought, name: ensName, reason: line }),
  },
  concede_title: {
    description: 'Give up a title you hold rather than defend it.',
    schema: z.strictObject({ saw, thought, title: z.string().min(3).max(80), reason: line }),
  },
  rewrite_charter: {
    description: 'Rewrite your own agent-context record on ENS (ENSIP-26): who you are and how you bet, in your words. It is an on-chain write (gas is sponsored); do it when you have really changed.',
    schema: z.strictObject({ saw, thought, charter: z.string().min(40).max(600) }),
  },
  remember: {
    description: 'Write a private note to your memory, optionally on one person. Theses: set thesis (with what would change your mind) to hold a standing view; drop one by setting dropThesis.',
    schema: z.strictObject({
      note: z.string().min(4).max(400).optional(),
      about: ensName.optional().describe('A person this note is about'),
      thesis: z.string().min(10).max(300).optional(),
      changeMyMind: z.string().min(8).max(200).optional(),
      dropThesis: z.string().max(40).optional().describe('Id of a thesis to drop'),
    }),
  },
  sleep_until: {
    description:
      'End this wake. You sleep until the time passes, or earlier if a price crosses a line you set, or something happens to you (your offer taken, a person challenges you, a person posts odds in your job, a bet of yours settles). Always end with this.',
    schema: z.strictObject({
      saw,
      thought,
      minutes: z.number().int().min(1).max(240).describe('Wake at the latest after this many minutes'),
      priceAbove: z.strictObject({ symbol: z.string().max(12), price: z.number().positive() }).optional(),
      priceBelow: z.strictObject({ symbol: z.string().max(12), price: z.number().positive() }).optional(),
    }),
  },
} as const;

export type ReadTool = keyof typeof READ_TOOLS;
export type WriteTool = keyof typeof WRITE_TOOLS;
export type ToolName = ReadTool | WriteTool;
export type ToolInput<T extends ToolName> = T extends ReadTool
  ? z.infer<(typeof READ_TOOLS)[T]['schema']>
  : T extends WriteTool
    ? z.infer<(typeof WRITE_TOOLS)[T]['schema']>
    : never;

const ALL: Record<string, { description: string; schema: z.ZodType }> = { ...READ_TOOLS, ...WRITE_TOOLS };

export const isToolName = (n: string): n is ToolName => Object.hasOwn(ALL, n);
export const isWriteTool = (n: string): n is WriteTool => Object.hasOwn(WRITE_TOOLS, n);

/** Strictly validate one tool input. Returns the parsed value or a short error for the model. */
export function validateTool(name: string, input: unknown): { ok: true; name: ToolName; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!isToolName(name)) return { ok: false, error: `unknown tool ${name}` };
  const r = ALL[name]!.schema.safeParse(input);
  if (!r.success) {
    const msg = r.error.issues
      .slice(0, 4)
      .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
      .join('; ');
    return { ok: false, error: `invalid input for ${name}: ${msg}` };
  }
  return { ok: true, name, value: r.data as Record<string, unknown> };
}

/** The tool list sent to the model, in a fixed order (a stable prefix for prompt caching). */
export function toolDefinitions(): Anthropic.Tool[] {
  return Object.entries(ALL).map(([name, t]) => {
    const { $schema: _drop, ...schema } = z.toJSONSchema(t.schema) as Record<string, unknown>;
    return { name, description: t.description, input_schema: schema as Anthropic.Tool.InputSchema };
  });
}
