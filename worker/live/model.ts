// Rows of the live read model -> the domain shapes of core/types.ts, the same
// ones the fixtures API serves. Ids: chain offer 7 is "o-7", chain bet 3 is "b-3".

import { getAddress, type Hex } from 'viem';
import type { PersonSummary } from '../../core/api';
import type { DeskStats } from '../../core/jobs';
import { houseIdentity, isHouseName } from '../agents/jobs';
import { toBigUnits, toUnitsString } from '../../core/money';
import type { Bet, Offer, OfferParams, Party, ProfileRecord, SidePool } from '../../core/types';
import { EMPTY_RECORD } from '../../core/odds-record';
import { parseOddsRecord, shortAddress } from './decode';
import type { BetRow, NameRow, OfferRow, SideRow } from './schema';

/** take() starts a bet this long after the take (anti-sniping). */
export const START_DELAY_S = 15;

export const offerKey = (n: number | bigint) => `o-${n}`;
export const betKey = (n: number | bigint) => `b-${n}`;

/** "o-7" -> 7, "b-3" -> 3 (a bare "7" works too); null if not a chain id. */
export function chainId(id: string, prefix: 'o' | 'b'): number | null {
  const m = new RegExp(`^(?:${prefix}-)?(\\d{1,15})$`).exec(id);
  return m ? Number(m[1]) : null;
}

export { EMPTY_RECORD };

/** Looks up names and records; the indexer and the read API share one per call. */
export class Directory {
  private names = new Map<string, NameRow | null>();
  private recs = new Map<string, string | null>();
  constructor(private sql: SqlStorage) {}

  nameRow(address: string): NameRow | null {
    const a = address.toLowerCase();
    if (!this.names.has(a)) this.names.set(a, this.sql.exec<NameRow>('SELECT * FROM names WHERE address = ?', a).toArray()[0] ?? null);
    return this.names.get(a) ?? null;
  }

  byName(name: string): NameRow | null {
    return this.sql.exec<NameRow>('SELECT * FROM names WHERE name = ? ORDER BY checked_at DESC LIMIT 1', name).toArray()[0] ?? null;
  }

  /**
   * The odds-record text for an account: its name's ENS odds-record (`name_records`, the same value the
   * Records tab reads), else the last text the record hook wrote for this address.
   */
  recordText(address: string): string | null {
    const a = address.toLowerCase();
    if (!this.recs.has(a)) {
      const name = this.nameRow(a)?.name;
      const byName = name ? this.sql.exec<{ text: string | null }>('SELECT text FROM name_records WHERE name = ?', name).toArray()[0] : undefined;
      this.recs.set(a, byName?.text ?? this.sql.exec<{ text: string }>('SELECT text FROM records WHERE address = ?', a).toArray()[0]?.text ?? null);
    }
    return this.recs.get(a) ?? null;
  }

  party(address: string): Party {
    const checksum = getAddress(address) as Hex;
    const row = this.nameRow(address);
    return { ensName: row?.name ?? shortAddress(checksum), address: checksum, kind: row?.kind ?? 'person' };
  }

  /** The offerer's pitch for chain offer `id`, if it wrote one. */
  pitch(id: number): string | null {
    return this.sql.exec<{ pitch: string }>('SELECT pitch FROM offer_pitches WHERE offer_id = ?', id).toArray()[0]?.pitch ?? null;
  }

  displayName(address: string): string {
    return this.party(address).ensName;
  }

  record(address: string): ProfileRecord {
    const ens = parseOddsRecord(this.recordText(address)) ?? { ...EMPTY_RECORD };
    // The record hook counts a bet only for its offerer, so a taker's ENS odds-record misses the bets they took.
    // The index has both sides: when it knows more settled bets, it is the record shown (ENS stays as written).
    const idx = this.settledRecord(address);
    return idx.bets > ens.bets ? idx : ens;
  }

  /**
   * Every bet this address was in (as offerer or taker) that settled or was refunded, counted the way the hook counts
   * an offerer's: bets, won, lost, and net = payout less own stake on a win, minus own stake on a loss, 0 on a refund.
   * `beforeS`: only bets whose deadline was before then (the Cup's "5 settled bets before it began", D79).
   */
  settledRecord(address: string, beforeS?: number): ProfileRecord {
    const a = address.toLowerCase();
    const rows = this.sql
      .exec<{ offerer: string; taker: string; offerer_stake: string; taker_stake: string; status: string; outcome: string | null; payout: string | null }>(
        `SELECT o.offerer AS offerer, b.taker AS taker, b.offerer_stake AS offerer_stake, b.taker_stake AS taker_stake, b.status AS status, b.outcome AS outcome, b.payout AS payout
         FROM bets b JOIN offers o ON o.id = b.offer_id
         WHERE (o.offerer = ? OR b.taker = ?) AND b.status IN ('settled', 'refunded') AND b.deadline_s < ?`,
        a,
        a,
        beforeS ?? Number.MAX_SAFE_INTEGER,
      )
      .toArray();
    let won = 0;
    let lost = 0;
    let net = 0n;
    for (const r of rows) {
      if (r.status !== 'settled' || !r.outcome) continue;
      const mine = r.offerer.toLowerCase() === a ? 'offerer' : 'taker';
      const myStake = toBigUnits(mine === 'offerer' ? r.offerer_stake : r.taker_stake);
      if (r.outcome === mine) {
        won++;
        const pot = toBigUnits(r.offerer_stake) + toBigUnits(r.taker_stake);
        net += (r.payout ? toBigUnits(r.payout) : pot - pot / 100n) - myStake;
      } else {
        lost++;
        net -= myStake;
      }
    }
    return { bets: rows.length, won, lost, net: toUnitsString(net) };
  }

  summary(address: string): PersonSummary {
    const p = this.party(address);
    // D74: a house agent's card carries its role, its job and its market-maker record.
    const house = isHouseName(p.ensName) ? houseIdentity(p.ensName, { stats: this.deskStats(address) }) : undefined;
    return { name: p.ensName, kind: p.kind, record: this.record(address), ...(house ? { house } : {}) };
  }

  /**
   * "posted 12 · taken 3 · up $1.70": offers it posted, of those how many someone took, and its net on settled
   * bets whose other side is not the house (D75's money from people; fees not counted).
   */
  deskStats(address: string): DeskStats {
    const a = address.toLowerCase();
    const posted = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM offers WHERE offerer = ?', a).one().n;
    const taken = this.sql.exec<{ n: number }>('SELECT COUNT(DISTINCT b.offer_id) AS n FROM bets b JOIN offers o ON o.id = b.offer_id WHERE o.offerer = ?', a).one().n;
    const rows = this.sql
      .exec<{ offerer: string; taker: string; offerer_stake: string; taker_stake: string; outcome: 'offerer' | 'taker' }>(
        "SELECT o.offerer AS offerer, b.taker AS taker, b.offerer_stake AS offerer_stake, b.taker_stake AS taker_stake, b.outcome AS outcome FROM bets b JOIN offers o ON o.id = b.offer_id WHERE b.status = 'settled' AND b.outcome IS NOT NULL AND (o.offerer = ? OR b.taker = ?)",
        a,
        a,
      )
      .toArray();
    let net = 0n;
    for (const r of rows) {
      const mine = r.offerer.toLowerCase() === a ? 'offerer' : 'taker';
      const other = mine === 'offerer' ? r.taker : r.offerer;
      if (isHouseName(this.party(other).ensName)) continue;
      const myStake = toBigUnits(mine === 'offerer' ? r.offerer_stake : r.taker_stake);
      const theirStake = toBigUnits(mine === 'offerer' ? r.taker_stake : r.offerer_stake);
      net += r.outcome === mine ? theirStake : -myStake;
    }
    return { posted, taken, net: toUnitsString(net) };
  }
}

/** The offer's deadline in ms. A duration offer's deadline depends on when it is taken; show the earliest possible. */
export function offerDeadline(row: OfferRow, now: number): number {
  if (row.deadline_s > 0) return row.deadline_s * 1000;
  const takeAt = Math.min(now, row.expires_at_s * 1000);
  return takeAt + (START_DELAY_S + row.duration_s) * 1000;
}

export function offerStatus(row: OfferRow, now: number): Offer['status'] {
  if (row.status !== 'open') return row.status;
  if (now > row.expires_at_s * 1000) return 'expired';
  if (row.deadline_s > 0 && now >= row.deadline_s * 1000) return 'expired';
  return 'open';
}

export function toOffer(row: OfferRow, dir: Directory, now: number): Offer | null {
  if (!row.params) return null;
  const params = JSON.parse(row.params) as OfferParams;
  const taken = toBigUnits(row.taker_stake) - toBigUnits(row.taker_remaining);
  return {
    id: offerKey(row.id),
    template: params.template,
    params,
    offerer: dir.party(row.offerer),
    offererStake: row.offerer_stake,
    takerStake: row.taker_stake,
    deadline: offerDeadline(row, now),
    expiresAt: row.expires_at_s * 1000,
    status: offerStatus(row, now),
    createdAt: row.created_at,
    ...(row.challenge_to ? { challengeTo: dir.displayName(row.challenge_to) } : {}),
    ...(taken > 0n ? { takenStake: toUnitsString(taken) } : {}),
    ...pitchOf(dir, row.id),
  };
}

function pitchOf(dir: Directory, id: number): { pitch?: string } {
  const p = dir.pitch(id);
  return p ? { pitch: p } : {};
}

export function toBet(row: BetRow, offer: OfferRow, dir: Directory, startPrices?: Record<string, number>): Bet | null {
  const base = toOffer(offer, dir, row.created_at);
  if (!base) return null;
  return {
    id: betKey(row.id),
    offer: {
      ...base,
      offererStake: row.offerer_stake,
      takerStake: row.taker_stake,
      takenStake: row.taker_stake,
      status: 'taken',
      deadline: row.deadline_s * 1000,
    },
    taker: dir.party(row.taker),
    startAt: row.start_at_s * 1000,
    deadline: row.deadline_s * 1000,
    sideCloseAt: row.side_close_at_s * 1000,
    status: row.status,
    ...(row.outcome ? { outcome: row.outcome } : {}),
    ...(row.settle_tx ? { settleTx: row.settle_tx as Hex } : {}),
    ...(startPrices && Object.keys(startPrices).length > 0
      ? { startPrices: Object.fromEntries(Object.entries(startPrices).map(([s, usd]) => [s, Math.round(usd * 100)])) }
      : {}),
  };
}

export function toSidePool(betId: number, entries: SideRow[], dir: Directory): SidePool {
  let yes = 0n;
  let no = 0n;
  for (const e of entries) {
    if (e.side === 'yes') yes += toBigUnits(e.amount);
    else no += toBigUnits(e.amount);
  }
  return {
    betId: betKey(betId),
    yesTotal: toUnitsString(yes),
    noTotal: toUnitsString(no),
    entries: entries.map((e) => ({ party: dir.party(e.bettor), side: e.side, amount: e.amount, at: e.at })),
  };
}
