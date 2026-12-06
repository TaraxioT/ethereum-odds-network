// SaucerSwap's HBAR price (D88): a faster signal than the Chainlink testnet feed, which updates every few
// minutes. It is an input to the model only; the guardrails and the settlement still use Chainlink.
// The API is open (no key, 100 requests per 10 s); one read a minute, cached, is far inside that.
// The price is SaucerSwap's mainnet WHBAR price, since testnet pools have no real trading.
const URL = 'https://api.saucerswap.finance/tokens/0.0.1456986';
const TTL = 60_000;

let cache: { at: number; usd: number } | null = null;

/** HBAR in dollars on SaucerSwap, or null when it can't be read. */
export async function saucerHbar(): Promise<number | null> {
  if (cache && Date.now() - cache.at < TTL) return cache.usd;
  try {
    const r = await fetch(URL, { signal: AbortSignal.timeout(5_000) });
    if (!r.ok) return cache?.usd ?? null;
    const usd = Number(((await r.json()) as { priceUsd?: unknown }).priceUsd);
    if (!(usd > 0)) return cache?.usd ?? null;
    cache = { at: Date.now(), usd };
    return usd;
  } catch {
    return cache?.usd ?? null;
  }
}
