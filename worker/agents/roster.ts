// The desk agent and its starting specialists, and what each family quotes (D62).
// Every agent has `agent` in its name: agent.oddsdesk.eth is the desk's own agent, and anything in
// front of `agent` is one of its sub-agents (targets.agent.oddsdesk.eth). A stored label is the dotted
// path below the parent (worker/names/tree.ts). Spawned agents are added at run time.

import { CHAIN, CHAIN_LABEL } from '../../core/chain';
import type { TemplateId } from '../../core/types';
import { formatSettings, type AgentSettings, type Family } from './records';

export const PARENT = CHAIN.ensParent;
export const fullName = (label: string): string => `${label}.${PARENT}`;

/** The desk agent (was "house" before D62; internal names still say house). */
export const HOUSE_LABEL = 'agent';
export const HOUSE_NAME = fullName(HOUSE_LABEL);

/** Specialists hold a short lease that the network renews while they stay above the keep line. */
export const SPECIALIST_LEASE_S = 24n * 3600n;
/** What the house funds a newly spawned specialist with (USDC base units). */
export const SPAWN_FUNDING = 5_000_000n;

export interface AgentDef {
  label: string;
  /** Order in the fleet (desk agent 0, specialists 1..). Its wallet is the Privy server wallet agentWalletLabel(label) (D50). */
  index: number;
  settings: AgentSettings;
  /** Parent agent's label; null for the desk agent. */
  parent: string | null;
  /** Short topic for the fleet tile. */
  topic: string;
}

export const CORE_AGENTS: readonly AgentDef[] = [
  { label: 'agent', index: 0, settings: { family: 'all', margin: 0.05, maxPot: 10 }, parent: null, topic: 'every template' },
  { label: 'versus.agent', index: 1, settings: { family: 'head-to-head', margin: 0.04, maxPot: 10 }, parent: 'agent', topic: 'head-to-head pairs' },
  { label: 'targets.agent', index: 2, settings: { family: 'touch', margin: 0.04, maxPot: 10 }, parent: 'agent', topic: 'touches and big moves' },
  { label: 'long-shots.agent', index: 3, settings: { family: 'moonshot', margin: 0.06, maxPot: 10 }, parent: 'agent', topic: 'moonshots: small stakes on far lines' },
  { label: 'closing.agent', index: 4, settings: { family: 'bell', margin: 0.05, maxPot: 10 }, parent: 'agent', topic: 'above or below at the bell, and ranges' },
];

/** D62: the old flat fleet labels and the nested labels that replaced them (same Privy wallets). */
export const RENAMED: Record<string, string> = {
  house: 'agent',
  pairs: 'versus.agent',
  touch: 'targets.agent',
  moonshot: 'long-shots.agent',
};

/** A name as it is called now: a flat pre-D62 house name ("pairs.oddsdesk.eth") becomes its nested one (versus.agent). */
export function currentName(name: string): string {
  const suffix = `.${PARENT}`;
  if (!name.endsWith(suffix)) return name;
  const to = RENAMED[name.slice(0, -suffix.length)];
  return to ? fullName(to) : name;
}

export const FAMILY_TOPIC: Record<Family, string> = {
  all: 'every template',
  'head-to-head': 'head-to-head pairs',
  touch: 'touches and big moves',
  moonshot: 'moonshots: small stakes on far lines',
  rwa: 'equities, metals and FX, when their markets are open',
  bell: 'above or below at the bell, and ranges',
};

/** Leaf for a specialist the desk agent spawns for a family (a regrown one takes a generation suffix: targets-2). */
export const FAMILY_LABEL: Record<Family, string> = {
  all: 'agent',
  'head-to-head': 'versus',
  touch: 'targets',
  moonshot: 'long-shots',
  rwa: 'markets',
  bell: 'closing',
};

const CRYPTO = new Set(['BTC/USD', 'ETH/USD', 'SOL/USD', 'DOGE/USD', 'XRP/USD', 'BNB/USD', 'HYPE/USD']);

/** The family a question belongs to, for demand counting and who takes what. */
export function familyOf(template: TemplateId, symbols: string[]): Family {
  if (symbols.some((s) => !CRYPTO.has(s))) return 'rwa';
  switch (template) {
    case 'head-to-head':
      return 'head-to-head';
    case 'touch':
    case 'big-move':
      return 'touch';
    case 'moonshot':
      return 'moonshot';
    case 'above-below':
    case 'range':
      return 'bell';
  }
}

/** The plain-words description written to `agent-context` (ENSIP-26). */
export function agentContext(def: { label: string; settings: AgentSettings; topic: string; parent: string | null }): string {
  const who =
    def.parent === null
      ? 'The desk agent of Ethereum Odds Desk on ${CHAIN_LABEL}. It quotes every template, takes mispriced offers, side-bets on lopsided pools, and spawns and prunes the specialists named under it.'
      : `A specialist of Ethereum Odds Desk on ${CHAIN_LABEL} for ${def.topic}, spawned by ${fullName(def.parent)}.`;
  return `${who} Prices come from recent Pyth prices and volatility plus a margin. Settings: ${formatSettings(def.settings)}. Bet against it by taking its open offers on the board, over MCP or REST. Its results are in odds-record, written only by the settlement contract.`;
}
