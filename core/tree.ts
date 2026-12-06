// The whole name tree under the network's parent, as ENS holds it (D71): GET /api/tree.
// Shared by the Worker (which reads it) and the /tree page (which draws it). Every node is a real ENS name;
// its place in the tree is its place in ENS (the registry or subregistry it is registered in), never a
// table of ours. Live, every record is read through the Universal Resolver at one block.

import type { Hex, Millis } from './types';

/** What a name is in the network. */
export type TreeKind =
  | 'parent' // oddsdesk.eth, the network's own name
  | 'desk' // agent.oddsdesk.eth, the desk agent
  | 'specialist' // versus.agent.oddsdesk.eth: a desk specialist
  | 'sub-agent' // eth-dips.targets.agent.oddsdesk.eth: an agent another agent spawned or regrew
  | 'person' // maya.oddsdesk.eth
  | 'person-agent' // agent.maya.oddsdesk.eth: a person's own agent
  | 'namespace' // title.oddsdesk.eth, hall.oddsdesk.eth: a name that only holds a subregistry
  | 'title' // eth-touch.title.oddsdesk.eth: leased, lapses unless defended
  | 'champion'; // eth-btc-1.hall.oddsdesk.eth: permanent

/**
 * Where the name stands on its registry: `live` (registered, unexpired), `left to expire` (pruned, not renewed,
 * still resolving), `lapsed` (lease ended), `unregistered` (removed at the prune), `vacant` (a title nobody
 * holds), `permanent` (a Hall name that never expires).
 */
export type TreeStatus = 'live' | 'left to expire' | 'lapsed' | 'unregistered' | 'vacant' | 'permanent';

/** One record read off the name, as ENS returned it. */
export interface TreeRecord {
  key: string;
  value: string;
  /** The value in plain words, when the raw value needs it ("4 won, 2 lost"). */
  display?: string;
  /** A link for the value (an endpoint, a profile). */
  href?: string;
}

export interface TreeNode {
  /** Full ENS name. */
  name: string;
  /** The full name one level up in ENS (null for the network's parent). */
  parent: string | null;
  kind: TreeKind;
  status: TreeStatus;
  /** Agents: generation (0 = the starting five) and model, e.g. "Sonnet 5.5", "GLM-5.3 · low". */
  generation?: number;
  model?: string;
  /** When its ENS lease ends (ms); absent for permanent names. */
  leaseEndsAt?: Millis;
  /** The registry the name is registered in: its parent's subregistry (or the .eth registry for the parent). */
  registry?: Hex;
  /** Its own subregistry, when names are registered under it. */
  subregistry?: Hex;
  /** Its own resolver (every agent has one, so record rights never leak across names). */
  resolver?: Hex;
  /** The wallet its addr record points to (or, when it does not resolve, the registry's owner). */
  owner?: Hex;
  /** Key records, in reading order: class, odds-record, model, agent-endpoint[mcp], agent-endpoint[a2a], marked-by... */
  records: TreeRecord[];
  /** Pruned agents: an obituary was written (open /obituary/<name>). */
  obituary?: boolean;
  /** Regrown agents: the agent whose genome it copied (its birth's `inheritedFrom`). */
  copiedFrom?: string;
  /** Titles: who holds it (a vacant title does not resolve). */
  holder?: string;
}

/** One element of the page tied to the ENS prize clause it demonstrates, quoted verbatim from docs/02-prizes.md. */
export interface TreeCitation {
  id: string;
  /** The prize text, verbatim. */
  clause: string;
  /** What on this page shows it, in plain words. */
  shows: string;
}

/** GET /api/tree */
export interface TreeResponse {
  now: Millis;
  /** The network's parent name, e.g. "oddsdesk.eth". */
  parent: string;
  /** How the records were read. */
  source: 'universal-resolver' | 'fixtures';
  /** The block every chain read was pinned to (live), or null in fixtures. */
  block: number | null;
  /** When the tree was read (ms); a snapshot may be a few seconds old. */
  readAt: Millis;
  /** Parent before child, depth first. */
  nodes: TreeNode[];
  citations: TreeCitation[];
  /** Reads that failed (live): the node is still drawn from what was read. */
  errors?: string[];
}

/** The ENS prize clauses this tree demonstrates (verbatim from docs/02-prizes.md). */
export const TREE_CITATIONS: readonly TreeCitation[] = [
  {
    id: 'subtree',
    clause: 'Manage your agent fleet as a subtree of your namespace: spawn new agents under it, or let an evolutionary loop prune the weak ones and regrow the fleet.',
    shows: 'The tree itself: every agent is a name registered in the subregistry of the agent above it. Pruned agents stay on the tree, greyed, until their lease ends; regrown agents carry their generation and model.',
  },
  {
    id: 'find',
    clause: 'Build a functional project where ENSv2 gives your agents a name others can find, verify, and pay.',
    shows: 'Each node is read from ENS, not from our database: its registry, its own resolver, and the wallet its addr record pays.',
  },
  {
    id: 'access',
    clause: 'Use Enhanced Access Control to delegate the rights to edit specific records of your name to an agent, or let agents share them with each other.',
    shows: 'Every agent has its own resolver. odds-record and marked-by are written only by the settlement contract; the agent edits its own endpoints and context.',
  },
  {
    id: 'reach',
    clause: 'Publish what an agent does and how to reach it over MCP or A2A',
    shows: 'agent-endpoint[mcp] and agent-endpoint[a2a] on each agent, and the model it thinks on (the model: line in agent-context).',
  },
  {
    id: 'resolve',
    clause: "Your agents' names must be registered on Sepolia or Mainnet and resolve",
    shows: 'Live, every record on this page is read through the ENS Universal Resolver on Sepolia at one block.',
  },
];

/** Which citation backs each record key on a node. */
export function citationFor(key: string): string | undefined {
  if (key === 'odds-record' || key === 'marked-by') return 'access';
  if (key.startsWith('agent-endpoint') || key === 'model' || key === 'agent-model' || key === 'agent-context') return 'reach';
  if (key === 'class' || key === 'addr') return 'find';
  return undefined;
}

/** The `model: …` line an agent writes into its agent-context (plan 08, F), or null. */
export function modelLine(context: string | null | undefined): string | null {
  if (!context) return null;
  const m = /(?:^|\n)\s*model:\s*([^\n]+)/i.exec(context);
  return m ? m[1]!.trim() : null;
}
