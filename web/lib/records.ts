// A record in words, the same everywhere (header, cards, Arena, Family):
// "4 won · 2 lost · net +$6.40". The numbers come from the API's
// PersonSummary.record / Profile.record, which the Worker reads from the
// name's ENS `odds-record` (one source for every surface).

import { formatUsd } from '../../core/money';
import type { ProfileRecord } from '../../core/types';

/** "+$6.40", "-$2", "$0". */
export function signedUsd(units: string | bigint): string {
  const v = typeof units === 'bigint' ? units : BigInt(units || '0');
  if (v === 0n) return '$0';
  return v > 0n ? `+${formatUsd(v)}` : formatUsd(v);
}

/** "4 won · 2 lost · net +$6.40", or "No settled bets yet". */
export function recordWords(record: ProfileRecord | null | undefined): string {
  if (!record || record.won + record.lost === 0) return 'No settled bets yet';
  return `${record.won} won · ${record.lost} lost · net ${signedUsd(record.net)}`;
}

/** The ENS odds-record value in words: "3 won, 2 lost". */
export function oddsRecordWords(record: Pick<ProfileRecord, 'won' | 'lost'> | null | undefined): string {
  if (!record) return '0 won, 0 lost';
  return `${record.won} won, ${record.lost} lost`;
}
