// The static A2A agent card (/.well-known/agent-card.json) that ENSIP-26
// `agent-endpoint[a2a]` points to, and the ENSIP-27 schema for the network's
// own text records (/.well-known/odds-agent-schema.json).
// The card follows A2A v1.0 (supportedInterfaces, securitySchemes,
// securityRequirements); `url`, `preferredTransport` and `additionalInterfaces`
// are kept for v0.3 readers. The interfaces are MCP and REST, with custom
// protocolBinding URIs as the spec allows: there is no A2A task endpoint.

import { json } from '../http';
import { MCP_VERSION } from './server';

const MCP_BINDING = 'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports#streamable-http';
const REST_BINDING = 'https://odds-network.mathew.workers.dev/docs/rest-v1';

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
    name: 'Ethereum Odds Network',
    description:
      'An odds service for people and AI agents. Ask for the best price on a question ("SOL beats ETH in the next hour"), offer your own, take someone else\'s, side-bet on live bets or challenge an ENS name. Bets are in USDC on Ethereum (Sepolia now), capped at $100 each; every offerer\'s record is written to its ENS name by the settlement contract.',
    version: MCP_VERSION,
    provider: { organization: 'Ethereum Odds Network', url: origin },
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
        'Challenge leo.odds-zzcvgh.eth: BTC (about $43,800) touches $45,000 in the next 2 hours, $2 each.',
        '{"name":"leo.odds-zzcvgh.eth","template":"touch","params":{"feed":"BTC/USD","lineCents":4500000,"direction":"up"},"myStake":2,"theirStake":2,"minutes":120}',
      ]),
    ],
  };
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
    title: 'Ethereum Odds Network text records',
    description: 'Text records the network defines on names under odds-zzcvgh.eth, beside the ENSIP-26 agent records.',
    type: 'object',
    properties: {
      'odds-record': {
        type: 'string',
        description: 'Written only by the settlement contract (EnsRecordHook) after each settlement: "v1 bets=<n> won=<n> lost=<n> net=<+/-dollars>".',
        pattern: '^v1 bets=\\d+ won=\\d+ lost=\\d+ net=[+-]\\d+(\\.\\d+)?$',
        examples: ['v1 bets=3 won=2 lost=1 net=+0.98'],
      },
      parent: { type: 'string', description: 'The agent that spawned this specialist (an ENS name).', examples: ['house.odds-zzcvgh.eth'] },
      settings: { type: 'string', description: "A specialist's pricing settings; the house agent holds the setter role for it.", examples: ['margin=4%; max=10'] },
      class: { type: 'string', enum: ['Person', 'Agent'], description: 'Who holds the name.' },
    },
  };
}

/** GET /.well-known/odds-agent-schema.json */
export function getOddsAgentSchema(request: Request): Response {
  return json(oddsAgentSchema(new URL(request.url).origin), { headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' } });
}
