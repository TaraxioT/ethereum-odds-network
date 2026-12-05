// SQLite tables of the live read model, kept in the EventLog Durable Object
// next to the `events` table. Addresses are stored lowercase; times on chain
// are seconds (columns ending in _s), everything else is milliseconds.

export const LIVE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS live_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // Every log (txHash:logIndex) or synthetic happening (expire:<offerId>) already turned into events.
  `CREATE TABLE IF NOT EXISTS live_seen (key TEXT PRIMARY KEY)`,
  `CREATE TABLE IF NOT EXISTS offers (
    id INTEGER PRIMARY KEY,
    offerer TEXT NOT NULL,
    source TEXT NOT NULL,
    params_raw TEXT NOT NULL,
    params TEXT,
    offerer_stake TEXT NOT NULL,
    taker_stake TEXT NOT NULL,
    offerer_remaining TEXT NOT NULL,
    taker_remaining TEXT NOT NULL,
    expires_at_s INTEGER NOT NULL,
    deadline_s INTEGER NOT NULL,
    duration_s INTEGER NOT NULL,
    challenge_to TEXT,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    tx TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS bets (
    id INTEGER PRIMARY KEY,
    offer_id INTEGER NOT NULL,
    taker TEXT NOT NULL,
    offerer_stake TEXT NOT NULL,
    taker_stake TEXT NOT NULL,
    start_at_s INTEGER NOT NULL,
    deadline_s INTEGER NOT NULL,
    side_close_at_s INTEGER NOT NULL,
    status TEXT NOT NULL,
    outcome TEXT,
    payout TEXT,
    settle_tx TEXT,
    record_after TEXT,
    created_at INTEGER NOT NULL,
    tx TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bets_by_offer ON bets (offer_id)`,
  `CREATE TABLE IF NOT EXISTS side_entries (
    key TEXT PRIMARY KEY,
    bet_id INTEGER NOT NULL,
    bettor TEXT NOT NULL,
    side TEXT NOT NULL,
    amount TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS side_by_bet ON side_entries (bet_id)`,
  `CREATE TABLE IF NOT EXISTS names (
    address TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    resolver TEXT NOT NULL,
    kind TEXT,
    description TEXT,
    checked_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS records (
    address TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    tx TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS prices (
    symbol TEXT NOT NULL,
    t INTEGER NOT NULL,
    price REAL NOT NULL,
    PRIMARY KEY (symbol, t)
  ) WITHOUT ROWID`,
  // Oracle prices at a bet's start and deadline (price NULL: Hermes had no update then).
  `CREATE TABLE IF NOT EXISTS bet_prices (
    bet_id INTEGER NOT NULL,
    symbol TEXT NOT NULL,
    at TEXT NOT NULL,
    t INTEGER NOT NULL,
    price REAL,
    PRIMARY KEY (bet_id, symbol, at)
  )`,
];

export function createLiveTables(sql: SqlStorage): void {
  for (const stmt of LIVE_SCHEMA) sql.exec(stmt);
}

/** Tables that hold one book's state (names and the price trail are book-independent). */
const BOOK_TABLES = ['live_seen', 'offers', 'bets', 'side_entries', 'records', 'bet_prices'] as const;

/**
 * The read model belongs to one OddsBook. When deployments point at a new book (a redeploy), forget the old
 * book's offers, bets, side bets, records and the log cursor, so nothing from the old book mixes in.
 * Returns true if it reset.
 */
export function resetForBook(sql: SqlStorage, book: string): boolean {
  const current = getMeta(sql, 'book');
  if (current === book.toLowerCase()) return false;
  for (const t of BOOK_TABLES) sql.exec(`DELETE FROM ${t}`);
  sql.exec("DELETE FROM live_meta WHERE key = 'cursor'");
  setMeta(sql, 'book', book.toLowerCase());
  return current !== null;
}

export type OfferRow = {
  id: number;
  offerer: string;
  source: string;
  params_raw: string;
  params: string | null;
  offerer_stake: string;
  taker_stake: string;
  offerer_remaining: string;
  taker_remaining: string;
  expires_at_s: number;
  deadline_s: number;
  duration_s: number;
  challenge_to: string | null;
  status: 'open' | 'taken' | 'cancelled' | 'expired';
  created_at: number;
  tx: string;
};

export type BetRow = {
  id: number;
  offer_id: number;
  taker: string;
  offerer_stake: string;
  taker_stake: string;
  start_at_s: number;
  deadline_s: number;
  side_close_at_s: number;
  status: 'live' | 'settled' | 'refunded';
  outcome: 'offerer' | 'taker' | null;
  payout: string | null;
  settle_tx: string | null;
  record_after: string | null;
  created_at: number;
  tx: string;
};

export type SideRow = {
  key: string;
  bet_id: number;
  bettor: string;
  side: 'yes' | 'no';
  amount: string;
  at: number;
};

export type NameRow = {
  address: string;
  name: string;
  resolver: string;
  kind: 'agent' | 'person' | null;
  description: string | null;
  checked_at: number | null;
};

export function getMeta(sql: SqlStorage, key: string): string | null {
  return sql.exec<{ value: string }>('SELECT value FROM live_meta WHERE key = ?', key).toArray()[0]?.value ?? null;
}

export function setMeta(sql: SqlStorage, key: string, value: string): void {
  sql.exec('INSERT OR REPLACE INTO live_meta (key, value) VALUES (?, ?)', key, value);
}
