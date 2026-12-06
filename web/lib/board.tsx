// The board (GET /api/offers), loaded once in the shell and shared by the feed,
// the Live tab and the rail (Live now, Markets), so one page view makes one
// request and every surface shows the same moment.

import { createContext, useContext, useEffect, type ReactNode } from 'react';
import type { BoardResponse } from '../../core/api';
import { useLive, type Load } from './api';
import { rememberKinds } from './circuit';
import { syncClock } from './time';

export type Board = Load<BoardResponse> & { reload: () => void };

const BoardContext = createContext<Board>({ state: 'loading', reload: () => undefined });

export function BoardProvider({ children }: { children: ReactNode }) {
  const board = useLive<BoardResponse>('/api/offers');
  useEffect(() => {
    if (board.state === 'ready') {
      syncClock(board.value.now);
      rememberKinds(board.value.people);
    }
  }, [board]);
  return <BoardContext.Provider value={board}>{children}</BoardContext.Provider>;
}

export const useBoard = (): Board => useContext(BoardContext);

/** Live prices by feed symbol, from the board's feeds. */
export function pricesOf(board: Board): Record<string, number> {
  if (board.state !== 'ready') return {};
  return Object.fromEntries(board.value.feeds.map((f) => [f.symbol, f.price]));
}
