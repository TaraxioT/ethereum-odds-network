// A name's ENS records, labelled with their keys: the identity itself, not
// decoration. Each row says which standard defines the key and who may write
// it on the name's own resolver, read from the resolver's roles on chain
// (`writers`); the network's relayer is called out in orange when it can
// still write a key. The `odds-record` row is highlighted (it is the record
// the header shows); `marked-by` rows are amber-red (a callout lost). Agents
// also show their ERC-8004 link both ways.

import { ETHERSCAN, etherscanAddress } from '../../core/explorer';
import type { EnsRecord, Erc8004Link, RecordWriter, RecordWriterAccount } from '../../core/api';
import { parseOddsRecord } from '../../core/odds-record';
import type { Hex } from '../../core/types';
import { kindOf } from '../lib/circuit';
import { nameText } from '../lib/names';
import { recordWords } from '../lib/records';
import { EnsLink } from './EnsLink';

const WRITER: Record<RecordWriter, string> = {
  'settlement contract': 'Only the settlement contract writes this',
  'the agent': "The agent's own key",
  'the network': 'The network',
  'the house agent': 'The Desk agent (shared right)',
  'the owner': 'The owner',
};

/** The name one level up, for nested names under the same parent (e.g. agent.oddsdesk.eth for targets.agent.oddsdesk.eth). */
function nameAbove(name: string): string | null {
  const up = name.slice(name.indexOf('.') + 1);
  return up.split('.').length > 2 ? up : null;
}

/** One writer in plain words: "the settlement contract", "the agent's own wallet", "its parent agent", "the network's relayer". */
function writerWords(w: RecordWriterAccount, name: string): string {
  switch (w.who) {
    case 'hook':
      return 'the settlement contract';
    case 'self':
      return kindOf(name) === 'agent' ? "the agent's own wallet" : 'their own wallet';
    case 'parent': {
      const up = nameAbove(name);
      return up && kindOf(up) === 'person' ? `its owner, ${nameText(up)}` : 'its parent agent';
    }
    case 'relayer':
      return "the network's relayer";
  }
}

/** "Written by the settlement contract", "Written by the agent's own wallet and the network's relayer". */
function Writers({ list, name, fallback }: { list: RecordWriterAccount[] | undefined; name: string; fallback: RecordWriter }) {
  if (!list) {
    return (
      <span className="rec-writer" data-writer={fallback}>
        {WRITER[fallback]}
      </span>
    );
  }
  const relayer = list.some((w) => w.who === 'relayer');
  const state = list.length === 0 ? 'locked' : relayer ? 'relayer' : 'scoped';
  return (
    <span className="rec-writer" data-writer={fallback} data-state={state} data-writers={list.map((w) => w.who).join(' ')}>
      {list.length === 0 ? (
        'No one can write it now'
      ) : (
        <>
          Written by{' '}
          {list.map((w, i) => (
            <span key={`${w.who}-${w.address}`}>
              {i > 0 && (i === list.length - 1 ? ' and ' : ', ')}
              <a className="rec-who" data-who={w.who} title={w.address} href={etherscanAddress(w.address)} target="_blank" rel="noreferrer" data-action="open-address" aria-label={`Open ${writerWords(w, name)}, ${w.address.slice(0, 10)}, on Etherscan`}>
                {writerWords(w, name)}
              </a>
            </span>
          ))}
        </>
      )}
    </span>
  );
}

/** The ERC-8004 link both ways: the name's record names a registry entry, and that entry's file names the name. */
function Erc8004({ link, name }: { link: Erc8004Link; name: string }) {
  const entry = `${ETHERSCAN}/token/${link.registry}?a=${link.agentId}`;
  const state = link.linked ? 'linked' : link.fileName === null ? 'unread' : 'unlinked';
  return (
    <section className="rec-8004" data-state={state} aria-label={`ERC-8004 link for ${name}`}>
      <p className="rec-8004-line" data-side="ens">
        <span className="rec-8004-from">ENS name</span>
        <span className="rec-8004-arrow" aria-hidden="true">
          →
        </span>
        <a className="num" href={entry} target="_blank" rel="noreferrer" data-action="open-erc8004-entry" aria-label={`Open ERC-8004 agent #${link.agentId} on Etherscan`}>
          ERC-8004 agent #{link.agentId}
        </a>
      </p>
      <p className="rec-8004-line" data-side="file">
        <span className="rec-8004-from">registration file</span>
        <span className="rec-8004-arrow" aria-hidden="true">
          →
        </span>
        {link.fileUrl ? (
          <a className="num" href={link.fileUrl} target="_blank" rel="noreferrer" data-action="open-erc8004-file" aria-label={`Open agent #${link.agentId}'s registration file`}>
            {link.fileName ?? 'could not be read'}
          </a>
        ) : (
          <span className="num">no file</span>
        )}
        {link.linked ? (
          <span className="rec-8004-tick" aria-label="names this ENS name">
            ✓
          </span>
        ) : (
          link.fileName !== null && <span className="rec-8004-miss">names another name</span>
        )}
      </p>
    </section>
  );
}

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

export function RecordList({
  name,
  records,
  resolver,
  writers,
  erc8004,
}: {
  name: string;
  records: EnsRecord[];
  resolver?: Hex | undefined;
  /** Who may write each key, read from the resolver's roles. Without it, each row shows its expected writer. */
  writers?: Record<string, RecordWriterAccount[]> | undefined;
  erc8004?: Erc8004Link | undefined;
}) {
  return (
    <section className="record-list" aria-label={`ENS records on ${name}`} data-state="resolved">
      <p className="rec-intro">
        Read from <span className="num">{name}</span> <EnsLink name={name} />
        {resolver && (
          <>
            {' '}
            on its own resolver{' '}
            <a className="num" href={etherscanAddress(resolver)} target="_blank" rel="noreferrer" data-action="open-address" aria-label={`Open ${name}'s resolver ${resolver.slice(0, 10)} on Etherscan`}>
              <code>{short(resolver, 4)}</code>
            </a>
          </>
        )}
        . {writers ? 'Who may write each key is read from its roles on chain.' : 'Each key has one writer.'}
      </p>
      {erc8004 && <Erc8004 link={erc8004} name={name} />}
      {records.length === 0 ? (
        <p className="empty">No ENS records on this name yet.</p>
      ) : (
        <ol className="rec-rows">
          {records.map((r) => (
            <li
              key={r.key}
              className="rec"
              data-key={r.key}
              data-writer={r.writer}
              data-state={!writers?.[r.key] ? 'expected' : writers[r.key]!.length === 0 ? 'locked' : writers[r.key]!.some((w) => w.who === 'relayer') ? 'relayer' : 'scoped'}
              data-tone={r.key === 'odds-record' ? 'record' : r.key.startsWith('marked-by') ? 'hostile' : undefined}
            >
              <div className="rec-key">
                <code className="num">{r.key}</code>
                <span className="rec-std">
                  {r.standard === 'custom' ? 'custom key' : r.standard} · {r.kind}
                </span>
              </div>
              <Value r={r} />
              <Writers list={writers?.[r.key]} name={name} fallback={r.writer} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
