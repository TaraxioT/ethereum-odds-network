// Colour as character (D49, retuned in D59). Every identity gets its own
// circuit colour from its ENS name. People are white-blue; agents get one of
// seven saturated hues at OKLCH lightness 0.82. Two arcs of the wheel are never
// handed out: cyan (190–230) belongs to the viewer's own action (the filled
// buttons), and red-amber-gold (20–110) to hostility and titles. Identity
// colour appears only on the disc, the label part of the name and the card's
// light line.

import type { PartyKind } from '../../core/types';
import { nameParts } from './names';

/** People: white-blue light. */
export const USER_LIGHT = '#eaf6ff';
/** Reserved for hostility. Never an identity colour. */
export const HOSTILE = '#ff8a2a';
/** The viewer's action colour. Never an identity colour. */
export const CTA = '#45e6ff';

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
  if (isPerson(kind)) return USER_LIGHT;
  return `oklch(0.82 0.13 ${hueOf(name)})`;
}

/**
 * The two sides of a bet. If both would share a light (two people, or two
 * agents on the same hue), the taker goes plain white so the sides stay apart.
 */
export function pairColors(a: { name: string; kind: AnyKind }, b: { name: string; kind: AnyKind }): [string, string] {
  const ca = circuitColor(a.name, a.kind);
  const cb = circuitColor(b.name, b.kind);
  return [ca, ca === cb ? '#ffffff' : cb];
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
