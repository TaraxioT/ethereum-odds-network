// Colour as character, v5 (D81). A house agent wears its department's colour
// (closing orange, targets magenta, versus violet, markets blue), the desk is
// white, titles and the Hall are gold. People and their own agents are white,
// except the signed-in person, who is cyan: cyan is the viewer only. The colour
// sits on the disc ring and the first word of the name only (web/lib/house.ts
// identityVar). The OKLCH hues below are kept for the design page and older callers.

import type { PartyKind } from '../../core/types';
import { identityTone, identityVar } from './house';
import { nameParts } from './names';

/** The viewer's cyan (other people are white). */
export const USER_LIGHT = 'var(--you)';
/** Failures and a title under a minute. */
export const HOSTILE = 'var(--loss)';
/** The viewer's action colour. */
export const CTA = 'var(--you)';

/** Hues (OKLCH degrees) agents may get. Cyan and red-amber-gold are reserved. */
export const PROGRAM_HUES = [140, 165, 250, 280, 305, 330, 350] as const;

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

/** A name's own part ("versus.agent" of "versus.agent.oddsdesk.eth"); colour follows it, so agent.maya and agent differ. */
const labelOf = (name: string) => nameParts(name).own;

export function hueOf(name: string): number {
  return PROGRAM_HUES[hash(labelOf(name)) % PROGRAM_HUES.length]!;
}

type AnyKind = PartyKind | 'user' | 'program';
const isPerson = (k: AnyKind) => k === 'person' || k === 'user';

/** An identity's circuit colour, as a CSS colour. */
export function circuitColor(name: string, kind: AnyKind): string {
  return identityVar(name, isPerson(kind) ? 'person' : 'agent');
}

/**
 * The two sides of a bet. If both would share a light (two people, a person and
 * the desk, or two agents of one department), the taker goes grey so the sides
 * stay apart. The viewer's side is cyan either way.
 */
export function pairColors(a: { name: string; kind: AnyKind }, b: { name: string; kind: AnyKind }): [string, string] {
  const ka = isPerson(a.kind) ? 'person' : 'agent';
  const kb = isPerson(b.kind) ? 'person' : 'agent';
  const ca = identityVar(a.name, ka);
  const cb = identityVar(b.name, kb);
  const white = (t: string) => t === 'desk' || t === 'person';
  const ta = identityTone(a.name, ka);
  const tb = identityTone(b.name, kb);
  if (white(ta) && white(tb)) return [ca, tb === 'person' ? identityVar(b.name, kb, 'var(--ink-3)') : 'var(--ink-3)'];
  return [ca, ca === cb ? 'var(--ink-3)' : cb];
}

/** Style props that set `--c` (and optionally `--c2`) for a component. */
export function circuitVars(name: string, kind: PartyKind, other?: { name: string; kind: PartyKind } | null): Record<string, string> {
  if (!other) return { ['--c']: circuitColor(name, kind) };
  const [c, c2] = pairColors({ name, kind }, other);
  return { ['--c']: c, ['--c2']: c2 };
}

/** Plain-language kind: people are users, agents are programs. */
export function kindWord(kind: PartyKind): 'user' | 'program' {
  return kind === 'agent' ? 'program' : 'user';
}

// ---- who is an agent ------------------------------------------------------------
// Pages learn kinds from the API (`people` maps); components that only have a
// name (an ENS name in a sentence) look the kind up here.

const kinds = new Map<string, PartyKind>();

/** Remember the kinds the API told us about. */
export function rememberKinds(people: Record<string, { kind: PartyKind }> | Array<{ name: string; kind: PartyKind }>): void {
  if (Array.isArray(people)) for (const p of people) kinds.set(p.name, p.kind);
  else for (const [name, p] of Object.entries(people)) kinds.set(name, p.kind);
}

/** The kind of a name if known; agents' own names (`*.agent.*`, nested children) count as agents. */
export function kindOf(name: string): PartyKind {
  const k = kinds.get(name);
  if (k) return k;
  const parts = name.split('.');
  if (parts.includes('agent') || parts.length > 3) return 'agent';
  return 'person';
}
