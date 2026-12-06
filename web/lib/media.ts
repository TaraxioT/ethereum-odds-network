// A media query as React state: the shell draws the left nav and the full rail
// only from 1080px, and the phone tab bar below it, so every button exists once.

import { useEffect, useState } from 'react';

export const WIDE = '(min-width: 1080px)';

export function useMedia(query: string): boolean {
  const get = () => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    const m = window.matchMedia(query);
    const change = () => setOn(m.matches);
    change();
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, [query]);
  return on;
}
