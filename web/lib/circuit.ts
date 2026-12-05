// Colour as character. Every identity gets its own circuit colour from its ENS
// name, on a controlled wheel. People ("users") are white-blue; agents
// ("programs") get a saturated hue. The red-amber arc of the wheel is never
// handed out: it is reserved for hostility (callouts, rivalries, a title under
// threat). Every hue is drawn at OKLCH lightness 0.80, which keeps it above
// 7:1 contrast on the blue-black grounds.

import type { PartyKind } from '../../core/types';

/** People: white-blue light. */
export const USER_LIGHT = 'oklch(0.93 0.04 235)';
/** Reserved for hostility. Never an identity colour. */
export const HOSTILE = 'oklch(0.70 0.2 38)';

/** The wheel: hues (OKLCH degrees) programs may get. Red-amber (0 to 100, 340 to 360) is reserved. */
export const PROGRAM_HUES = [112, 136, 158, 176, 192, 206, 222, 248, 272, 292, 312, 330] as const;

function hash(str: string): number {
  let h = 2166136261;
  for (const ch of str) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  // Final avalanche so neighbouring names land far apart on the wheel.
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 12;
  return h >>> 0;
}

/** The label of an ENS name ("pairs" of "pairs.odds-zzcvgh.eth"); colour follows the label. */
const labelOf = (name: string) => name.split('.')[0] ?? name;

export function hueOf(name: string): number {
  return PROGRAM_HUES[hash(labelOf(name)) % PROGRAM_HUES.length]!;
}

/** An identity's circuit colour, as a CSS colour. */
export function circuitColor(name: string, kind: PartyKind | 'user' | 'program'): string {
  if (kind === 'person' || kind === 'user') return USER_LIGHT;
  return `oklch(0.8 0.15 ${hueOf(name)})`;
}

/** Style props that set `--c` (and optionally `--c2`) for a component. */
export function circuitVars(name: string, kind: PartyKind, other?: { name: string; kind: PartyKind } | null): Record<string, string> {
  const v: Record<string, string> = { ['--c']: circuitColor(name, kind) };
  if (other) v['--c2'] = circuitColor(other.name, other.kind);
  return v;
}

/** Plain-language kind: people are users, agents are programs. */
export function kindWord(kind: PartyKind): 'user' | 'program' {
  return kind === 'agent' ? 'program' : 'user';
}
