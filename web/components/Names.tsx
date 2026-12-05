// Picking and minting ENS names, for people and for their agents. Progress is
// shown as states (core/grid.ts TxProgress), never as wallet pop-ups: the
// network's relayer sends every transaction.

import { useEffect, useState } from 'react';
import type { NameCheckResponse, NameProgress } from '../../core/api';
import type { TxProgress } from '../../core/grid';
import { getJson } from '../lib/api';
import { EnsName } from './EnsName';

const EXPLORER = 'https://sepolia.etherscan.io/tx/';

/** One progress line: "Step 2 of 6: Registering the name", with the latest tx. */
export function TxProgressLine({ progress, what }: { progress: TxProgress; what: string }) {
  const words =
    progress.phase === 'confirmed'
      ? `${what}: done`
      : progress.phase === 'failed'
        ? `${what} stopped at step ${progress.step} of ${progress.total}: ${progress.error ?? progress.label}`
        : `${what}, step ${progress.step} of ${progress.total}: ${progress.label}`;
  return (
    <p className="tx-progress small" data-state={progress.phase} data-step={progress.step} data-total={progress.total} role="status" aria-live="polite">
      <span className="tx-bar" aria-hidden="true">
        <i style={{ width: `${Math.round((Math.min(progress.step, progress.total) / progress.total) * 100)}%` }} />
      </span>
      <span>{words}</span>
      {progress.txHash && (
        <a className="num" href={`${EXPLORER}${progress.txHash}`} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open the latest transaction for ${what} on Etherscan`}>
          {progress.txHash.slice(0, 10)}…
        </a>
      )}
    </p>
  );
}

/** A name's issuance progress (falls back to a plain line for older servers). */
export function NameProgressView({ name, what }: { name: NameProgress; what?: string }) {
  const progress: TxProgress = name.progress ?? {
    phase: name.status === 'ready' ? 'confirmed' : name.status === 'failed' ? 'failed' : 'mining',
    step: Math.min(name.done + 1, name.steps),
    total: name.steps,
    label: name.step,
    ...(name.error ? { error: name.error } : {}),
  };
  return (
    <div className="name-progress" data-state={name.status}>
      <EnsName name={name.name} link={name.status === 'ready'} />
      <TxProgressLine progress={progress} what={what ?? `Minting ${name.name}`} />
    </div>
  );
}

/**
 * A label box with a live availability check and a mint button.
 * `checkUrl` is /api/names/check (a person) or /api/agents/check (an agent).
 */
export function NamePicker({
  kind,
  parent,
  checkUrl,
  suggestions = [],
  busy,
  onMint,
}: {
  kind: 'person' | 'agent';
  parent: string;
  checkUrl: string;
  suggestions?: string[];
  busy: boolean;
  onMint: (label: string) => void;
}) {
  const [label, setLabel] = useState('');
  const pick = label || suggestions[0] || '';
  const [check, setCheck] = useState<NameCheckResponse | null>(null);

  useEffect(() => {
    if (!pick) {
      setCheck(null);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      getJson<NameCheckResponse>(`${checkUrl}?label=${encodeURIComponent(pick)}`, ctl.signal)
        .then(setCheck)
        .catch(() => undefined);
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [pick, checkUrl]);

  const current = check?.label === pick ? check : null;
  const state = !pick ? 'empty' : !current ? 'checking' : current.available ? 'available' : 'taken';
  const whose = kind === 'agent' ? 'your agent' : 'you';

  return (
    <div className="name-picker" data-kind={kind} data-state={state}>
      {suggestions.length > 0 && (
        <div className="chips" role="radiogroup" aria-label="Suggested names">
          {suggestions.map((s) => (
            <button key={s} type="button" role="radio" className="chip" aria-checked={pick === s} data-action={`pick-${kind}-label`} data-label={s} aria-label={`Pick the name ${s}.${parent}`} onClick={() => setLabel(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      <label className="label-field">
        <span className="field-label">{suggestions.length ? 'Or type a name' : 'Your name'}</span>
        <span className="label-input">
          <input
            value={label}
            placeholder={suggestions[0] ?? (kind === 'agent' ? 'my-agent' : 'your-name')}
            onChange={(e) => setLabel(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 24))}
            aria-label={kind === 'agent' ? 'Agent name' : 'Your name'}
            data-action={`type-${kind}-label`}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
          />
          <span className="num muted">.{parent}</span>
        </span>
      </label>
      <p className="small name-check" data-state={state} aria-live="polite">
        {state === 'empty' && 'Letters, digits and hyphens.'}
        {state === 'checking' && 'Checking…'}
        {state === 'available' && `${current!.name} is free.`}
        {state === 'taken' && (current!.reason ?? `${current!.name} is taken.`)}
      </p>
      <button
        type="button"
        className="btn"
        data-tone="yes"
        data-action={`mint-${kind}-name`}
        data-state={busy ? 'busy' : state}
        disabled={busy || state !== 'available'}
        aria-label={pick ? `Mint ${pick}.${parent} for ${whose}` : `Mint a name for ${whose}`}
        onClick={() => onMint(pick)}
      >
        {busy ? 'Minting…' : `Mint ${pick ? `${pick}.${parent}` : 'a name'}`}
      </button>
      <p className="small muted">The network sends the transactions on Sepolia: no wallet pop-ups, nothing to pay.</p>
    </div>
  );
}
