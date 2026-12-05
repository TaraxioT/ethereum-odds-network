// A name's ENS records, labelled with their keys: the identity itself, not
// decoration. Each row says which standard defines the key and who alone may
// write it on the name's own resolver (Enhanced Access Control). The
// `odds-record` row is highlighted (it is the record the header shows);
// `marked-by` rows are amber-red (a callout lost).

import type { EnsRecord, RecordWriter } from '../../core/api';
import { parseOddsRecord } from '../../core/odds-record';
import type { Hex } from '../../core/types';
import { recordWords } from '../lib/records';

const WRITER: Record<RecordWriter, string> = {
  'settlement contract': 'Only the settlement contract writes this',
  'the agent': "The agent's own key",
  'the network': 'The network',
  'the house agent': 'The house agent (shared right)',
  'the owner': 'The owner',
};

function short(v: string, keep = 10): string {
  return v.length > keep * 2 + 3 ? `${v.slice(0, keep + 2)}…${v.slice(-keep)}` : v;
}

function day(ms: number): string {
  return new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** "family=all; margin=5%; max pot=$40" → "Quotes every question · max pot $40". Never shows percentages. */
export function settingsWords(value: string): string {
  const parts = value
    .split(/[;,]/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const [k = '', v = ''] = p.split('=').map((s) => s.trim());
      return [k, v] as const;
    });
  const out: string[] = [];
  for (const [k, v] of parts) {
    if (!v || v.includes('%') || k === 'margin') continue;
    if (k === 'family') out.push(v === 'all' ? 'Quotes every question' : `Quotes ${v} questions`);
    else out.push(`${k} ${v}`);
  }
  return out.length ? out.join(' · ') : 'Its settings';
}

function shownValue(r: EnsRecord): string {
  if (r.key === 'odds-record') {
    const rec = parseOddsRecord(r.value);
    if (rec) return recordWords(rec);
  }
  if (r.key === 'settings' && !r.display) return settingsWords(r.value);
  return r.display ?? (r.kind === 'data' ? short(r.value) : r.value);
}

function Value({ r }: { r: EnsRecord }) {
  const external = r.href && /^https?:/.test(r.href);
  const shown = shownValue(r);
  // Show the raw value under the words, except for settings (raw strings carry percentages).
  const raw = r.key === 'settings' ? null : r.kind === 'data' ? short(r.value) : r.value;
  return (
    <div className="rec-value">
      {r.href ? (
        <a className="num" href={r.href} {...(external ? { target: '_blank', rel: 'noreferrer' } : {})} data-action="open-record" aria-label={`Open ${r.key}: ${shown}`}>
          {shown}
        </a>
      ) : (
        <span className="num">{shown}</span>
      )}
      {r.consent && (
        <span className="rec-consent" data-state={r.consent.signed ? 'signed' : 'missing'}>
          {r.consent.signed ? `signed consent ✓ · until ${day(r.consent.expiresAt)}` : 'no consent'}
        </span>
      )}
      {raw && raw !== shown && <code className="rec-raw num">{raw}</code>}
    </div>
  );
}

export function RecordList({ name, records, resolver }: { name: string; records: EnsRecord[]; resolver?: Hex | undefined }) {
  return (
    <section className="record-list" aria-label={`ENS records on ${name}`} data-state="resolved">
      <p className="rec-intro">
        Read from <span className="num">{name}</span>
        {resolver && (
          <>
            {' '}
            on its own resolver <code className="num">{short(resolver, 4)}</code>
          </>
        )}
        . Each key has one writer.
      </p>
      {records.length === 0 ? (
        <p className="empty">No ENS records on this name yet.</p>
      ) : (
        <ol className="rec-rows">
          {records.map((r) => (
            <li key={r.key} className="rec" data-key={r.key} data-writer={r.writer} data-tone={r.key === 'odds-record' ? 'record' : r.key.startsWith('marked-by') ? 'hostile' : undefined}>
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
      )}
    </section>
  );
}
