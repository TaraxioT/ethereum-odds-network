// Fleet wallet labels (also the Privy external_id), pure so scripts can use them (D50, D62).

/** D62: nested fleet labels that keep the Privy wallet of the flat name they replaced. */
export const KEPT_WALLETS: Readonly<Record<string, string>> = {
  agent: 'agent-house',
  'targets.agent': 'agent-touch',
  'versus.agent': 'agent-pairs',
  'long-shots.agent': 'agent-moonshot',
};

/** A fleet agent's wallet label from its stored label (leaves are unique across the fleet, D62). */
export const agentWalletLabel = (agent: string): string => KEPT_WALLETS[agent] ?? `agent-${agent.split('.')[0]}`;
