// D62: agent names, nesting and the sub-agent label rule (pure parts).
import { describe, expect, it } from 'vitest';
import { checkChildLeaf, nextGeneration } from '../worker/names/agent-label';
import { depthOf, leafOf, parentLabelOf, saltFor } from '../worker/names/tree';
import { agentWalletLabel } from '../worker/wallets/labels';
import { CORE_AGENTS, HOUSE_LABEL, HOUSE_NAME, RENAMED, fullName } from '../worker/agents/roster';
import { personAgentLabel } from '../worker/names/issue';
import { keccak256, toBytes } from 'viem';

describe('agent names (D62)', () => {
  it('the desk agent and its specialists carry `agent` in their names', () => {
    expect(HOUSE_LABEL).toBe('agent');
    expect(HOUSE_NAME).toBe('agent.oddsdesk.eth');
    expect(CORE_AGENTS.map((a) => fullName(a.label))).toEqual([
      'agent.oddsdesk.eth',
      'versus.agent.oddsdesk.eth',
      'targets.agent.oddsdesk.eth',
      'long-shots.agent.oddsdesk.eth',
      'closing.agent.oddsdesk.eth',
    ]);
    for (const a of CORE_AGENTS.slice(1)) expect(a.parent).toBe('agent');
    expect(fullName(personAgentLabel('leo'))).toBe('agent.leo.oddsdesk.eth');
  });

  it('renamed agents keep their Privy wallets; new ones use their leaf', () => {
    expect(agentWalletLabel('agent')).toBe('agent-house');
    expect(agentWalletLabel('targets.agent')).toBe('agent-touch');
    expect(agentWalletLabel('versus.agent')).toBe('agent-pairs');
    expect(agentWalletLabel('long-shots.agent')).toBe('agent-moonshot');
    expect(agentWalletLabel('closing.agent')).toBe('agent-closing');
    expect(agentWalletLabel('eth-dips.targets.agent')).toBe('agent-eth-dips');
    // The old flat labels still reach the same wallets (the rename keeps money where it is).
    for (const [from, to] of Object.entries(RENAMED)) expect(agentWalletLabel(from)).toBe(agentWalletLabel(to));
  });

  it('maps stored labels to leaves, parents and depth', () => {
    expect(leafOf('eth-dips.targets.agent')).toBe('eth-dips');
    expect(parentLabelOf('eth-dips.targets.agent')).toBe('targets.agent');
    expect(parentLabelOf('targets.agent')).toBe('agent');
    expect(parentLabelOf('agent')).toBeNull();
    expect(depthOf('agent')).toBe(1);
    expect(depthOf('eth-dips.targets.agent')).toBe(3);
  });

  it('moves agent.oddsdesk.eth to a fresh salt so the old namespace is never reattached', () => {
    expect(saltFor('agent.oddsdesk.eth', 'registry')).toBe(BigInt(keccak256(toBytes('eon:agent.oddsdesk.eth:registry:2'))));
    expect(saltFor('agent.oddsdesk.eth', 'resolver')).toBe(BigInt(keccak256(toBytes('eon:agent.oddsdesk.eth:resolver:2'))));
    expect(saltFor('targets.agent.oddsdesk.eth', 'resolver')).toBe(BigInt(keccak256(toBytes('eon:targets.agent.oddsdesk.eth:resolver'))));
  });
});

describe('the sub-agent label rule (D62)', () => {
  it('accepts <asset>-<plain word>', () => {
    expect(checkChildLeaf('eth-dips')).toEqual({ leaf: 'eth-dips' });
    expect(checkChildLeaf('BTC-Breakouts')).toEqual({ leaf: 'btc-breakouts' });
    expect(checkChildLeaf('xau-closes')).toEqual({ leaf: 'xau-closes' });
  });

  it('refuses invented names, unknown assets, odd words and more than two words', () => {
    for (const bad of ['jitter', 'kite', 'eth', 'eth-jitter', 'pepe-dips', 'eth-dips-now', 'eth_dips', 'eth-dips-2', '']) {
      expect('error' in checkChildLeaf(bad)).toBe(true);
    }
  });

  it('never reuses a label: the next generation instead', () => {
    expect(nextGeneration('eth-dips', new Set())).toBe('eth-dips');
    expect(nextGeneration('eth-dips', new Set(['eth-dips']))).toBe('eth-dips-2');
    expect(nextGeneration('targets', new Set(['targets', 'targets-2']))).toBe('targets-3');
  });
});
