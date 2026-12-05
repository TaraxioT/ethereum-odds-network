// ENS names as the page shows them: the real name, never a nickname. The part
// a name has of its own ("versus.agent", "eth-wicks.targets.agent", "maya") is
// bright; the shared parent (".oddsdesk.eth") is dimmed. In sentences the
// parent is left off, so "maya backs versus.agent with $1".

/** Split a name into its own part and the parent suffix ("oddsdesk.eth"); names of two labels or fewer have no parent shown. */
export function nameParts(name: string): { own: string; parent: string } {
  const parts = name.split('.');
  if (parts.length <= 2) return { own: name, parent: '' };
  return { own: parts.slice(0, -2).join('.'), parent: parts.slice(-2).join('.') };
}

/** A name for a sentence: everything but the parent ("targets.agent" of "targets.agent.oddsdesk.eth"). */
export function nameText(name: string): string {
  return nameParts(name).own;
}
