// The desk's agents from GET /api/fleet, read once and shared (refreshed every
// minute): what each one thinks on (its genome's model and effort) and its score.
// Cards show the model as a small tag beside the name (Plan 08 F, display only).

import { useSyncExternalStore } from 'react';
import type { FleetAgent, FleetResponse } from '../../core/api';
import { brainLabel } from '../../core/genome';
import { getJson } from './api';

const REFRESH_MS = 60_000;
let agents = new Map<string, FleetAgent>();
let loadedAt = 0;
let loading = false;
const subs = new Set<() => void>();

function load() {
  if (loading || Date.now() - loadedAt < REFRESH_MS) return;
  loading = true;
  void getJson<FleetResponse>('/api/fleet')
    .then((r) => {
      agents = new Map(r.agents.map((a) => [a.name, a]));
      loadedAt = Date.now();
      for (const s of subs) s();
    })
    .catch(() => {
      loadedAt = Date.now() - REFRESH_MS + 10_000; // try again in 10 s
    })
    .finally(() => {
      loading = false;
    });
}

/** The fleet by ENS name (empty until loaded). */
export function useFleet(): Map<string, FleetAgent> {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      load();
      const t = setInterval(load, REFRESH_MS);
      return () => {
        subs.delete(cb);
        clearInterval(t);
      };
    },
    () => agents,
    () => agents,
  );
}

/** "GLM-5.3 · low", "Sonnet 5.5", or null for a person or an agent with no genome. */
export function modelOf(fleet: Map<string, FleetAgent>, name: string): string | null {
  const g = fleet.get(name)?.genome;
  return g ? brainLabel(g) : null;
}
