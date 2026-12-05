// Pyth price feeds the templates can use. Checked live on 5 December 2026
// (docs/10-findings.md, "Pyth on Ethereum Sepolia").
// `entitled: false` means our Hermes key gets HTTP 403 for that feed, so it can't settle.

import type { Hex } from './types';

export type FeedAssetClass = 'crypto' | 'us-equity' | 'metal' | 'fx';

/** When Pyth publishes, in New York time, as observed in the data (not Hermes metadata). */
export type MarketHours = '24/7' | 'us-equity-24/5' | 'cme-23/5' | 'fx-24/5';

export interface PythFeed {
  symbol: string;
  /** Short label for pickers, e.g. "ETH". */
  label: string;
  id: Hex;
  assetClass: FeedAssetClass;
  expo: number;
  marketHours: MarketHours;
  entitled: boolean;
}

export const FEEDS: readonly PythFeed[] = [
  { symbol: 'BTC/USD', label: 'BTC', id: '0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43', assetClass: 'crypto', expo: -8, marketHours: '24/7', entitled: true },
  { symbol: 'ETH/USD', label: 'ETH', id: '0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace', assetClass: 'crypto', expo: -8, marketHours: '24/7', entitled: true },
  { symbol: 'SOL/USD', label: 'SOL', id: '0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d', assetClass: 'crypto', expo: -8, marketHours: '24/7', entitled: true },
  { symbol: 'DOGE/USD', label: 'DOGE', id: '0xdcef50dd0a4cd2dcc17e45df1676dcb336a11a61c69df7a0299b0150c672d25c', assetClass: 'crypto', expo: -8, marketHours: '24/7', entitled: true },
  { symbol: 'XRP/USD', label: 'XRP', id: '0xec5d399846a9209f3fe5881d70aae9268c94339ff9817e8d18ff19fa05eea1c8', assetClass: 'crypto', expo: -8, marketHours: '24/7', entitled: true },
  { symbol: 'BNB/USD', label: 'BNB', id: '0x2f95862b045670cd22bee3114c39763a4a08beeb663b145d283c31d7d1101c4f', assetClass: 'crypto', expo: -8, marketHours: '24/7', entitled: true },
  { symbol: 'HYPE/USD', label: 'HYPE', id: '0x4279e31cc369bbcc2faf022b382b080e32a8e689ff20fbc530d2a603eb6cd98b', assetClass: 'crypto', expo: -8, marketHours: '24/7', entitled: true },
  { symbol: 'TSLA', label: 'TSLA', id: '0x16dad506d7db8da01c87581c87ca897a012a153557d4d578c3b9c9e1bc0632f1', assetClass: 'us-equity', expo: -5, marketHours: 'us-equity-24/5', entitled: true },
  { symbol: 'QQQ', label: 'QQQ', id: '0x9695e2b96ea7b3859da9ed25b7a46a920a776e2fdae19a7bcfdf2b219230452d', assetClass: 'us-equity', expo: -5, marketHours: 'us-equity-24/5', entitled: true },
  { symbol: 'XAU/USD', label: 'Gold', id: '0x765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2', assetClass: 'metal', expo: -3, marketHours: 'cme-23/5', entitled: true },
  { symbol: 'XAG/USD', label: 'Silver', id: '0xf2fb02c32b055c805e7238d628e5e9dadef274376114eb1f012337cabe93871e', assetClass: 'metal', expo: -5, marketHours: 'cme-23/5', entitled: true },
  { symbol: 'EUR/USD', label: 'EUR/USD', id: '0xa995d00bb36a63cef7fd2c287dc105fc8f3d93779f062f09551b0af3e81ec30b', assetClass: 'fx', expo: -5, marketHours: 'fx-24/5', entitled: true },
  { symbol: 'USD/JPY', label: 'USD/JPY', id: '0xef2c98c804ba503c6a707e38be4dfbb16683775f195b091252bf24693042fd52', assetClass: 'fx', expo: -3, marketHours: 'fx-24/5', entitled: true },
] as const;

export function feedByLabel(label: string): PythFeed | undefined {
  return FEEDS.find((f) => f.label === label || f.symbol === label);
}

/** New York wall-clock parts for a UTC instant. */
function nyParts(ms: number): { day: number; minutes: number } {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday ?? 'Sun');
  return { day, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/**
 * Whether Pyth publishes this feed at `ms`. Weekly windows observed on 5 December 2026;
 * exchange holidays are not modelled (UNVERIFIED for holiday dates).
 */
export function isMarketOpen(hours: MarketHours, ms: number): boolean {
  if (hours === '24/7') return true;
  const { day, minutes } = nyParts(ms);
  const open = (d: number, m: number) => day > d || (day === d && minutes >= m);
  const beforeFriClose = (m: number) => day < 5 || (day === 5 && minutes < m);
  switch (hours) {
    case 'us-equity-24/5': // Sun 20:00 → Fri 20:00
      return day !== 6 && (day === 0 ? minutes >= 20 * 60 : beforeFriClose(20 * 60));
    case 'fx-24/5': // Sun 17:00 → Fri 17:00
      return day !== 6 && (day === 0 ? minutes >= 17 * 60 : beforeFriClose(17 * 60));
    case 'cme-23/5': // Sun 18:00 → Fri 17:00, daily break 17:00–18:00
      if (day === 6) return false;
      if (day === 0) return minutes >= 18 * 60;
      if (minutes >= 17 * 60 && minutes < 18 * 60) return false;
      return open(1, 0) && beforeFriClose(17 * 60);
  }
}
