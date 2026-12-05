// The one aria-live announcer. Any component calls announce("Offer taken")
// and the message is read out by screen readers and visible to automation.

export const ANNOUNCER_ID = 'announcer';

export function announce(message: string): void {
  const el = document.getElementById(ANNOUNCER_ID);
  if (!el) return;
  // Clear first so repeating the same message is announced again.
  el.textContent = '';
  requestAnimationFrame(() => {
    el.textContent = message;
  });
}
