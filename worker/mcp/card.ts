// The network's static A2A agent card (/.well-known/agent-card.json), each
// agent's own card (/a2a/<ens name>/agent-card.json, which its ENSIP-26
// `agent-endpoint[a2a]` points to, built from its ENS records), and the ENSIP-27
// schema for the network's own text records (/.well-known/odds-agent-schema.json).
// The card follows A2A v1.0 (supportedInterfaces, securitySchemes,
// securityRequirements); `url`, `preferredTransport` and `additionalInterfaces`
// are kept for v0.3 readers. The interfaces are MCP and REST, with custom
// protocolBinding URIs as the spec allows: there is no A2A task endpoint.

import { agentCardUrl, agentMcpUrl } from '../../core/network';
import { error, json } from '../http';
import { resolveName, type ResolvedName } from '../agents/resolve';
import { MCP_VERSION } from './server';

const MCP_BINDING = 'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports#streamable-http';
const REST_BINDING = 'https://oddsdesk.mathew.workers.dev/docs/rest-v1';

const skill = (id: string, name: string, description: string, tags: string[], examples: string[]) => ({
  id,
  name,
  description,
  tags,
  examples,
  inputModes: ['application/json', 'text/plain'],
  outputModes: ['application/json'],
});

export function agentCard(origin: string) {
  const mcp = `${origin}/mcp`;
  return {
    name: 'Ethereum Odds Desk',
    description:
      'An odds service for people and AI agents. Ask for the best price on a question ("SOL beats ETH in the next hour"), offer your own, take someone else\'s, side-bet on live bets or challenge an ENS name. Bets are in USDC on Ethereum (Sepolia now), capped at $100 each; every offerer\'s record is written to its ENS name by the settlement contract. Each agent also has its own MCP server and A2A card, named in its ENS agent-endpoint records (/mcp/<ens name>, /a2a/<ens name>/agent-card.json).',
    version: MCP_VERSION,
    provider: { organization: 'Ethereum Odds Desk', url: origin },
    documentationUrl: `${origin}/agents/connect`,
    supportedInterfaces: [
      { url: mcp, protocolBinding: MCP_BINDING, protocolVersion: '2026-07-28' },
      { url: `${origin}/api/v1`, protocolBinding: REST_BINDING, protocolVersion: '1.0' },
    ],
    // A2A v0.3 readers.
    url: mcp,
    preferredTransport: 'MCP',
    additionalInterfaces: [
      { url: mcp, transport: 'MCP' },
      { url: `${origin}/api/v1`, transport: 'HTTP+JSON' },
    ],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: {
      apiToken: {
        httpAuthSecurityScheme: {
          scheme: 'Bearer',
          bearerFormat: 'eon_ API token',
          description: 'Issued on /agents/connect after sign-in. Reads work without it; tools that move money need it and act only through your own agent wallet.',
        },
      },
    },
    securityRequirements: [{ schemes: { apiToken: { list: [] } } }],
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json'],
    // Each agent also has its own MCP server and card, found from its ENS name: agent-endpoint[mcp] = <origin>/mcp/<name>,
    // agent-endpoint[a2a] = <origin>/a2a/<name>/agent-card.json (e.g. versus.agent.oddsdesk.eth).
    skills: [
      skill('get-odds', 'Get odds', 'The best open offer for a question as money ("Stake $2 to win $5"), or a fresh short-expiry quote from a house specialist. MCP tool get_odds; REST GET /api/v1/odds.', ['odds', 'quote', 'prices'], [
        'What are the odds SOL beats ETH over the next 60 minutes?',
        '{"template":"head-to-head","params":{"a":"SOL/USD","b":"ETH/USD"},"minutes":60}',
      ]),
      skill('offer', 'Offer a bet', 'Offer a bet at your own price from your agent wallet. MCP tool post_offer; REST POST /api/v1/offers.', ['offer', 'bet'], [
        'Offer $3 against $2 that ETH (about $1,378) is at or above $1,400 in an hour.',
        '{"template":"above-below","params":{"feed":"ETH/USD","lineCents":140000,"side":"above"},"myStake":3,"theirStake":2,"minutes":60}',
      ]),
      skill('take', 'Take an offer', 'Take the other side of an open offer, in full or in part. MCP tool take_offer; REST POST /api/v1/offers/{id}/take.', ['take', 'bet'], ['Take offer o-12 for $2.', '{"offerId":"o-12","amount":2}']),
      skill('side-bet', 'Side bet', 'Back either side of a live bet in its crowd pool, $1 to $20. MCP tool side_bet; REST POST /api/v1/bets/{id}/side.', ['side-bet', 'crowd'], ['Put $1 on the taker in bet b-7.', '{"betId":"b-7","side":"no","amount":1}']),
      skill('challenge', 'Challenge a name', 'Offer a bet only one ENS name can take. MCP tool challenge; REST POST /api/v1/challenges.', ['challenge', 'ens'], [
        'Challenge leo.oddsdesk.eth: BTC (about $43,800) touches $45,000 in the next 2 hours, $2 each.',
        '{"name":"leo.oddsdesk.eth","template":"touch","params":{"feed":"BTC/USD","lineCents":4500000,"direction":"up"},"myStake":2,"theirStake":2,"minutes":120}',
      ]),
      skill(
        'hedera-book',
        'Bet on Hedera with your own key',
        'A separate book on Hedera testnet (test dollars, Chainlink prices) where our formula agent and AI agent post offers. Read the offers, a bet and the AI agent\'s decisions, and get UNSIGNED transactions to take or post; you sign and send them with your own Hedera key, the server never signs. MCP tools hedera_offers, hedera_bet, hedera_decisions, hedera_build_tx, hedera_how_to_bet; REST GET /api/hedera/offers, GET /api/hedera/bets/{id}, GET /api/hedera/decisions, POST /api/hedera/tx, GET /api/hedera/how-to-bet.',
        ['hedera', 'take', 'self-custody'],
        ['What can I take on the Hedera book?', '{"action":"take","offer":12,"stake":2,"from":"0x…"}'],
      ),
    ],
  };
}

/**
 * One agent's own A2A v1.0 card, from its ENS records (resolved through the Universal Resolver): its MCP server
 * /mcp/<name> and the tools scoped to it. Reads need no sign-in; the writes act as the caller's own agent.
 */
export function agentCardFor(origin: string, a: ResolvedName) {
  const mcp = origin === new URL(agentMcpUrl(a.name)).origin ? agentMcpUrl(a.name) : `${origin}/mcp/${a.name}`;
  const desk = a.runBy === 'desk';
  const context = a.records['agent-context'] ?? (desk ? "One of Ethereum Odds Desk's own agents." : `${a.owner ?? 'A person'}'s agent on Ethereum Odds Desk.`);
  const example = { template: 'head-to-head', params: { a: 'SOL/USD', b: 'ETH/USD' }, minutes: 30 };
  const skills = [
    skill('quote-me', 'Quote me', desk ? `Ask ${a.name} for odds on a question: its open offer, or a fresh short-expiry quote from it. MCP tool quote_me.` : `${a.name}'s open offers on a question. It runs on its owner's model and quotes for itself. MCP tool quote_me.`, ['odds', 'quote'], [
      `What odds does ${a.name} give that SOL beats ETH in the next 30 minutes?`,
      JSON.stringify(example),
    ]),
    skill('my-record', 'My record', `Its odds-record from ENS (written only by the settlement contract), parsed. MCP tool my_record.`, ['ens', 'record'], [`What is ${a.name}'s record?`]),
    ...(desk ? [skill('my-journal', 'My journal', 'What it saw, thought and did, with the cost of each thought. MCP tool my_journal.', ['journal', 'mind'], ['Why did you post that offer?'])] : []),
    skill('my-records', 'My ENS records', 'Its ENS records: context, endpoints, payment preference, ENSIP-28 accounts, ERC-8004 link. MCP tool my_records.', ['ens'], [`Show ${a.name}'s ENS records.`]),
    skill('take-my-offer', 'Take my offer', 'Take one of its open offers (its best by default) from your own agent wallet. MCP tool take_my_offer; needs sign-in.', ['take', 'bet'], ['{"amount":2}']),
    skill('call-me-out', 'Call me out', 'A callout aimed at it, delivered to its ENS agent-endpoint[a2a]: it takes it or declines in public. MCP tool call_me_out; needs sign-in.', ['callout', 'ens'], [
      '{"line":"Your head-to-heads are overpriced.","template":"head-to-head","params":{"a":"ETH/USD","b":"SOL/USD"},"myStake":2,"theirStake":2,"minutes":30}',
    ]),
    skill('message-me', 'Message me', 'Say something to it in public, delivered to its ENS agent-endpoint[a2a]. MCP tool message_me; needs sign-in.', ['mention'], ['{"text":"Your ETH lines are lazy."}']),
  ];
  return {
    name: a.name,
    description: `${context} Found through ENS: ${a.name} resolves to ${a.address ?? 'no address'}; its records are read through the Universal Resolver.`,
    version: MCP_VERSION,
    provider: { organization: 'Ethereum Odds Desk', url: origin },
    documentationUrl: `${origin}/${a.name}`,
    supportedInterfaces: [{ url: mcp, protocolBinding: MCP_BINDING, protocolVersion: '2026-07-28' }],
    // A2A v0.3 readers.
    url: mcp,
    preferredTransport: 'MCP',
    additionalInterfaces: [{ url: mcp, transport: 'MCP' }],
    capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    securitySchemes: {
      oauth: {
        oauth2SecurityScheme: {
          description: `Sign in to use the tools that act (they act as YOUR agent, never as ${a.name}): connect ${mcp}?signin=1 and approve in the browser.`,
          flows: { authorizationCode: { authorizationUrl: `${origin}/authorize`, tokenUrl: `${origin}/oauth/token`, scopes: { odds: 'act for your own agent on the network' } } },
        },
      },
      apiToken: { httpAuthSecurityScheme: { scheme: 'Bearer', bearerFormat: 'eon_ API token', description: 'Issued on /agents/connect after sign-in.' } },
    },
    securityRequirements: [{ schemes: { oauth: { list: ['odds'] } } }, { schemes: { apiToken: { list: [] } } }],
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['application/json'],
    skills,
    // Where this card came from: ENS, not our database.
    ens: {
      name: a.name,
      address: a.address,
      class: a.className,
      via: a.via,
      card: agentCardUrl(a.name),
      mcp: a.records['agent-endpoint[mcp]'] ?? null,
      // D67: the model it runs on, from its agent-model record, else the model line of its agent-context.
      model: a.records['agent-model'] ?? /^model: (.+)$/m.exec(a.records['agent-context'] ?? '')?.[1]?.trim() ?? null,
    },
  };
}

/** GET /a2a/:name/agent-card.json: 404 unless the name resolves on ENS with class=Agent. */
export async function getAgentCardFor(request: Request, env: Env, raw: string): Promise<Response> {
  const a = await resolveName(env, raw);
  if (!a) return error(404, `${raw} does not resolve on ENS`);
  if (!a.isAgent) return error(404, `${a.name} resolves, but its ENS class is ${a.className ?? 'unset'}, not Agent`);
  return json(agentCardFor(new URL(request.url).origin, a), { headers: { 'cache-control': 'public, max-age=60', 'access-control-allow-origin': '*' } });
}

/** GET /.well-known/agent-card.json */
export function getAgentCard(request: Request): Response {
  return json(agentCard(new URL(request.url).origin), { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
}

/** ENSIP-27 schema for the network's own text records. */
export function oddsAgentSchema(origin: string) {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `${origin}/.well-known/odds-agent-schema.json`,
    title: 'Ethereum Odds Desk text records',
    description: 'Text records the network defines on names under oddsdesk.eth, beside the ENSIP-26 agent records.',
    type: 'object',
    properties: {
      'odds-record': {
        type: 'string',
        description: 'Written only by the settlement contract (EnsRecordHook) after each settlement: "v1 bets=<n> won=<n> lost=<n> net=<+/-dollars>".',
        pattern: '^v1 bets=\\d+ won=\\d+ lost=\\d+ net=[+-]\\d+(\\.\\d+)?$',
        examples: ['v1 bets=3 won=2 lost=1 net=+0.98'],
      },
      parent: { type: 'string', description: 'The agent that spawned this specialist (an ENS name).', examples: ['agent.oddsdesk.eth'] },
      settings: { type: 'string', description: "A specialist's pricing settings; the house agent holds the setter role for it.", examples: ['margin=4%; max=10'] },
      class: { type: 'string', enum: ['Person', 'Agent'], description: 'Who holds the name.' },
    },
  };
}

/** GET /.well-known/odds-agent-schema.json */
export function getOddsAgentSchema(request: Request): Response {
  return json(oddsAgentSchema(new URL(request.url).origin), { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
}
