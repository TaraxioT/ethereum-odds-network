// The one aria-live announcer, made visible as the Recogniser: a bar across
// the top of the screen. Every action outcome goes through announce(): screen
// readers read it, automation reads #announcer, and people see the line draw
// in under the header. When the keeper settles a bet or a title lapses
// (`recognise()`), the recogniser itself crosses the top, slowly, carrying the
// line. The text stays in the region until the next announcement.

import { useEffect, useState } from 'react';

export const ANNOUNCER_ID = 'announcer';

/** ok and info: an action's outcome; error: it failed; keeper: the network acted (settlement, lapse). */
export type Tone = 'ok' | 'error' | 'info' | 'keeper';
let push: ((message: string, tone: Tone) => void) | null = null;

export function announce(message: string, tone: Tone = 'ok'): void {
  push?.(message, tone);
}

/** The keeper settled a bet or a title lapsed: the recogniser crosses the top. */
export function recognise(message: string): void {
  push?.(message, 'keeper');
}

/** The recogniser's outline: a wide arch on two legs. Drawn from lines, no fill. */
function RecogniserGlyph() {
  return (
    <svg className="rec-glyph" viewBox="0 0 120 34" width="120" height="34" aria-hidden="true">
      <path d="M4 33 V12 L14 4 H106 L116 12 V33" fill="none" />
      <path d="M22 33 V14 H40 L46 9 H74 L80 14 H98 V33" fill="none" />
      <path d="M50 9 V4 M70 9 V4" fill="none" />
    </svg>
  );
}

export function Announcer() {
  const [text, setText] = useState('');
  const [tone, setTone] = useState<Tone>('info');
  const [shown, setShown] = useState(false);
  const [n, setN] = useState(0);
  useEffect(() => {
    let hide: ReturnType<typeof setTimeout> | undefined;
    push = (message, t) => {
      clearTimeout(hide);
      // Clear first so repeating the same message is announced again.
      setText('');
      requestAnimationFrame(() => {
        setText(message);
        setTone(t);
        setShown(true);
        setN((x) => x + 1);
      });
      hide = setTimeout(() => setShown(false), t === 'keeper' ? 11_000 : 7_000);
    };
    return () => {
      push = null;
      clearTimeout(hide);
    };
  }, []);
  return (
    <div className="recogniser announcer" data-tone={tone} data-state={shown ? 'shown' : 'faded'}>
      {shown && tone === 'keeper' && (
        <span className="rec-runner" key={n}>
          <RecogniserGlyph />
        </span>
      )}
      <span className="rec-track" key={`t${n}`} aria-hidden="true" />
      <p id={ANNOUNCER_ID} role="status" aria-live="polite" aria-atomic="true">
        {text}
      </p>
    </div>
  );
}
