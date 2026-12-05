// The one aria-live announcer. Every action outcome goes through announce():
// screen readers read it, automation reads #announcer, and people see it as a
// short line at the bottom of the screen that fades after a few seconds
// (the text stays in the region until the next announcement).

import { useEffect, useState } from 'react';

export const ANNOUNCER_ID = 'announcer';

export type Tone = 'ok' | 'error' | 'info';
let push: ((message: string, tone: Tone) => void) | null = null;

export function announce(message: string, tone: Tone = 'ok'): void {
  push?.(message, tone);
}

export function Announcer() {
  const [text, setText] = useState('');
  const [tone, setTone] = useState<Tone>('info');
  const [shown, setShown] = useState(false);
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
      });
      hide = setTimeout(() => setShown(false), 7_000);
    };
    return () => {
      push = null;
      clearTimeout(hide);
    };
  }, []);
  return (
    <div className="announcer" data-tone={tone} data-state={shown ? 'shown' : 'faded'}>
      <p id={ANNOUNCER_ID} role="status" aria-live="polite" aria-atomic="true">
        {text}
      </p>
    </div>
  );
}
