// `?pace=video`: recording mode. New feed items are spaced at least 1.5s apart
// and Wire lines are held longer, so every state reads on video.

let cached: boolean | null = null;

export function isVideoPace(): boolean {
  if (cached !== null) return cached;
  if (typeof location === 'undefined') return false;
  const p = new URLSearchParams(location.search).get('pace');
  if (p === 'video') {
    try {
      sessionStorage.setItem('pace', 'video');
    } catch {
      /* private mode */
    }
  }
  let stored: string | null = null;
  try {
    stored = sessionStorage.getItem('pace');
  } catch {
    stored = null;
  }
  cached = p === 'video' || (p === null && stored === 'video');
  return cached;
}

/** Least time between two new feed items rezzing in. */
export const feedGapMs = () => (isVideoPace() ? 1500 : 600);
/** Least time a Wire line holds the top before the next one takes it. */
export const wireHoldMs = () => (isVideoPace() ? 2600 : 2000);
