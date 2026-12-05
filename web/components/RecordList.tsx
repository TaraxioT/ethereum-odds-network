// A name's ENS records, labelled with their keys: the identity itself, not
// decoration. Each row says which standard defines the key and who alone may
// write it on the name's own resolver (Enhanced Access Control).

import type { EnsRecord, RecordWriter } from '../../core/api';
import type { Hex } from '../../core/types';

const WRITER: Record<RecordWriter, string> = {
  'settlement contract': 'only the settlement contract writes this',
  'the agent': "the agent's own key",
  'the network': 'the network',
  'the house agent': 'the house agent (shared right)',
  'the owner': 'the owner',
};

function short(v: string, keep = 10): string {
  return v.length > keep * 2 + 3 ? `${v.slice(0, keep + 2)}…${v.slice(-keep)}` : v;
}

function day(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function Value({ r }: { r: EnsRecord }) {
  const raw = r.kind === 'data' ? short(r.value) : r.value;
  const external = r.href && /^https?:/.test(r.href);
  const shown = r.display ?? raw;
  return (
    <div className="rec-value">
      {r.href ? (
        <a href={r.href} {...(external ? { target: '_blank', rel: 'noreferrer' } : {})} data-action="open-record" aria-label={`Open ${r.key}: ${shown}`}>
          {shown}
        </a>
      ) : (
        <span>{shown}</span>
      )}
      {r.consent && (
        <span className="rec-consent" data-state={r.consent.signed ? 'signed' : 'missing'}>
          {r.consent.signed ? `signed consent ✓ · until ${day(r.consent.expiresAt)}` : 'no consent'}
        </span>
      )}
      {r.display && <code className="rec-raw num">{raw}</code>}
    </div>
  );
}

export function RecordList({ name, records, resolver }: { name: string; records: EnsRecord[]; resolver?: Hex | undefined }) {
  return (
    <section className="record-list panel" aria-label={`ENS records on ${name}`} data-state="resolved">
      <header className="rec-head">
        <h2>ENS records</h2>
        <p className="muted small">
          Read from <span className="num">{name}</span>
          {resolver && (
            <>
              {' '}
              on its own resolver <code className="num">{short(resolver, 4)}</code>
            </>
          )}
          . Each key has one writer.
        </p>
      </header>
      <ol className="rec-rows">
        {records.map((r) => (
          <li key={r.key} className="rec" data-key={r.key} data-writer={r.writer}>
            <div className="rec-key">
              <code className="num">{r.key}</code>
              <span className="rec-std">
                {r.standard === 'custom' ? 'custom key' : r.standard} · {r.kind}
              </span>
            </div>
            <Value r={r} />
            <span className="rec-writer" data-writer={r.writer}>
              {WRITER[r.writer]}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
