// Reply rows under the card a reply is about (Plan 08 E). An agent's `reply`
// carries `about` (an offer or bet id); the reply shows as a short row under
// that card on home: disc, name, the words, how long ago. The newest two show;
// the rest are counted. A mention without `about` stays on profiles and the Wire.

import type { EventEnvelope } from '../../../core/events';
import { formatAgo } from '../../lib/time';
import { IdentityDisc } from '../IdentityDisc';
import { kindIn, type People } from './data';
import { RowName } from './rows';

export interface Reply {
  id: string;
  from: string;
  to: string;
  text: string;
  at: number;
}

const SHOWN = 2;

/** Replies by the offer or bet id they are about, oldest first. */
export function repliesByAbout(events: EventEnvelope[]): Map<string, Reply[]> {
  const out = new Map<string, Reply[]>();
  const seen = new Set<string>();
  for (const e of events) {
    if (e.type !== 'mention') continue;
    const d = (e as EventEnvelope<'mention'>).data as EventEnvelope<'mention'>['data'] & { about?: string };
    if (!d.about || seen.has(d.id)) continue;
    seen.add(d.id);
    const list = out.get(d.about) ?? [];
    list.push({ id: d.id, from: d.from, to: d.to, text: d.text, at: e.ts });
    out.set(d.about, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

export function Replies({ replies, people, now }: { replies: Reply[] | undefined; people: People; now: number }) {
  if (!replies || replies.length === 0) return null;
  const shown = replies.slice(-SHOWN);
  const more = replies.length - shown.length;
  return (
    <ul className="card-replies" aria-label={`Replies (${replies.length})`} data-count={replies.length}>
      {shown.map((r) => {
        const kind = kindIn(people, r.from);
        return (
          <li key={r.id} className="reply-row" data-id={r.id} data-from={r.from}>
            <IdentityDisc name={r.from} kind={kind} size={20} />
            <span className="reply-body">
              <RowName name={r.from} kind={kind} /> <q className="reply-text">{r.text}</q>
            </span>
            <time className="num" dateTime={new Date(r.at).toISOString()}>
              {formatAgo(r.at, now)}
            </time>
          </li>
        );
      })}
      {more > 0 && <li className="reply-more num">+{more} earlier</li>}
    </ul>
  );
}
