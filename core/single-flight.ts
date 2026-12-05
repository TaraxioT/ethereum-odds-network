// Single-flight runner behind the web app's `useLive` (web/lib/api.ts). Pure, so it is tested
// without a browser.
//
// `trigger()` starts `run` unless a run is already in flight; then it only marks the result stale,
// and `run` starts once more when the current one settles. A refresh therefore never aborts a
// request in flight (a slow response would otherwise never land, and the page would sit on
// "Loading…"). `stop()` aborts the current run's signal and ignores every trigger after it.

export interface SingleFlight {
  trigger: () => void;
  stop: () => void;
}

export function singleFlight(run: (signal: AbortSignal) => Promise<void>): SingleFlight {
  const ctrl = new AbortController();
  let inFlight = false;
  let dirty = false;
  const trigger = (): void => {
    if (ctrl.signal.aborted) return;
    if (inFlight) {
      dirty = true;
      return;
    }
    inFlight = true;
    dirty = false;
    run(ctrl.signal)
      .catch(() => undefined)
      .finally(() => {
        inFlight = false;
        if (dirty) trigger();
      });
  };
  return { trigger, stop: () => ctrl.abort() };
}
