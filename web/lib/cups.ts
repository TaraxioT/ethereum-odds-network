// The Agentic Markets Cup (D79) from GET /api/cups (CupsResponse, core/cup.ts).

import type { Cup, CupsResponse } from '../../core/cup';
import { useLive } from './api';

export interface CupsLoad {
  state: 'loading' | 'ready' | 'error';
  cups: Cup[];
  message?: string;
  reload: () => void;
}

export function useCups(): CupsLoad {
  const load = useLive<CupsResponse>('/api/cups', 30_000);
  if (load.state === 'ready') return { state: 'ready', cups: load.value.cups, reload: load.reload };
  if (load.state === 'error') return { state: 'error', cups: [], message: load.message, reload: load.reload };
  return { state: 'loading', cups: [], reload: load.reload };
}

/** The cup to show first: the live one, else the next to start, else the latest. */
export function headlineCup(cups: Cup[]): Cup | null {
  return cups.find((c) => c.status === 'live') ?? cups.find((c) => c.status === 'upcoming') ?? cups[0] ?? null;
}

/** The standings, most wins first. */
export function standingsOf(cup: Cup): Cup['standings'] {
  return [...cup.standings].sort((a, b) => b.wins - a.wins || a.name.localeCompare(b.name));
}
