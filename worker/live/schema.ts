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
  // Each name's ENS odds-record as the Universal Resolver serves it (what the Records tab shows):
  // the one source of a name's record. Written on every RecordUpdated and re-read in the background.
  // An agent's one-line pitch for its offer (off chain; core/types.ts Offer.pitch).
  `CREATE TABLE IF NOT EXISTS offer_pitches (
    offer_id INTEGER PRIMARY KEY,
    pitch TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS name_records (
    name TEXT PRIMARY KEY,
    text TEXT,
    read_at INTEGER NOT NULL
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
  // Directed offers' extra terms (OddsBook v2 OfferTerms): exclusive window and title flag.
  `CREATE TABLE IF NOT EXISTS offer_terms (
    offer_id INTEGER PRIMARY KEY,
    exclusive_until_s INTEGER NOT NULL,
    title TEXT
  )`,
  // Titles known from TitleCreated (labelhash -> label).
  `CREATE TABLE IF NOT EXISTS titles (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    topic TEXT NOT NULL
  )`,
  // Marks: the winner of a callout written as marked-by on the loser's name.
  `CREATE TABLE IF NOT EXISTS marks (
    bet_id INTEGER PRIMARY KEY,
    loser TEXT NOT NULL,
    winner TEXT NOT NULL,
    by_name TEXT NOT NULL,
    written INTEGER NOT NULL,
    at INTEGER NOT NULL,
    tx TEXT NOT NULL
  )`,
  // D79: cups from the Cups contract (CupLaunched), named by CupNamed.
  `CREATE TABLE IF NOT EXISTS cups (
    id INTEGER PRIMARY KEY,
    launcher TEXT NOT NULL,
    bounty TEXT NOT NULL,
    rule INTEGER NOT NULL,
    wins_needed INTEGER NOT NULL,
    starts_at_s INTEGER NOT NULL,
    ends_at_s INTEGER NOT NULL,
    name TEXT
  )`,
  // The Hall: permanent names, one per crowning.
  `CREATE TABLE IF NOT EXISTS champions (
    hall_label TEXT PRIMARY KEY,
    title_id TEXT NOT NULL,
    holder TEXT NOT NULL,
    defences INTEGER NOT NULL,
    citation TEXT NOT NULL,
    at INTEGER NOT NULL,
    tx TEXT NOT NULL
  )`,
];

export function createLiveTables(sql: SqlStorage): void {
  for (const stmt of LIVE_SCHEMA) sql.exec(stmt);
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

export type MarkRow = { bet_id: number; loser: string; winner: string; by_name: string; written: number; at: number; tx: string };
export type ChampionRow = { hall_label: string; title_id: string; holder: string; defences: number; citation: string; at: number; tx: string };
