// ENS names as the page shows them: the real name, never a nickname. The part
// a name has of its own ("versus.agent", "eth-wicks.targets.agent", "maya") is
// bright; the shared parent (".oddsdesk.eth") is dimmed. In sentences the
// parent is left off, so "maya put $1 on versus.agent".

/** Split a name into its own part and the parent suffix ("oddsdesk.eth"); names of two labels or fewer have no parent shown. */
export function nameParts(name: string): { own: string; parent: string } {
  const parts = name.split('.');
  if (parts.length <= 2) return { own: name, parent: '' };
  return { own: parts.slice(0, -2).join('.'), parent: parts.slice(-2).join('.') };
}

/** The desk agent's own part: its name is agent.<parent> (agent.oddsdesk.eth). */
const DESK_OWN = 'agent';

/** True for the desk agent, agent.oddsdesk.eth. */
export const isDeskAgent = (name: string): boolean => nameParts(name).own === DESK_OWN;

/**
 * A name for a sentence: everything but the parent ("targets.agent" of "targets.agent.oddsdesk.eth").
 * The desk agent is "Desk agent", never the bare "agent" (Plan 08 D).
 */
export function nameText(name: string): string {
  const own = nameParts(name).own;
  return own === DESK_OWN ? 'Desk agent' : own;
}

/**
 * The shortest plain name, for a button: "targets" (targets.agent), "eth-dips" (eth-dips.targets.agent),
 * "maya", "Desk agent", "maya's agent" (agent.maya).
 */
export function shortName(name: string): string {
  const own = nameParts(name).own;
  if (own === DESK_OWN) return 'Desk agent';
  const labels = own.split('.');
  if (labels[0] === DESK_OWN && labels.length === 2) return `${labels[1]}'s agent`;
  return labels[0]!;
}
