// News headlines for the AI agent: public RSS feeds, read at most once every five minutes.
// Headlines are text from the open web. They go to the model as information only; whatever they say,
// the guardrails in core/hedera.ts still decide what may be sent.
export interface Headline {
  title: string;
  /** When it was published, unix seconds. */
  at: number;
}

const FEEDS = [
  'https://news.google.com/rss/search?q=(hedera%20OR%20HBAR%20OR%20bitcoin%20OR%20ethereum)%20when%3A6h&hl=en-US&gl=US&ceid=US:en',
  'https://cointelegraph.com/rss',
  'https://www.coindesk.com/arc/outboundfeeds/rss/',
];
const KEEP = 8;
const REFRESH = 5 * 60_000;

const unescape = (s: string) =>
  s
    .replace(/<!\[CDATA\[(.*?)\]\]>/gs, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();

export function parseRss(xml: string): Headline[] {
  const out: Headline[] = [];
  for (const item of xml.match(/<item[\s>][\s\S]*?<\/item>/g) ?? []) {
    const title = /<title>([\s\S]*?)<\/title>/.exec(item)?.[1];
    const date = /<pubDate>([\s\S]*?)<\/pubDate>/.exec(item)?.[1];
    const at = date ? Math.floor(Date.parse(date) / 1000) : NaN;
    if (title && Number.isFinite(at)) out.push({ title: unescape(title).slice(0, 160), at });
  }
  return out;
}

let cache: { at: number; items: Headline[] } | undefined;

/** The newest headlines, newest first. An empty list when no feed answers: the agent then decides on prices alone. */
export async function headlines(): Promise<Headline[]> {
  if (cache && Date.now() - cache.at < REFRESH) return cache.items;
  for (const url of FEEDS) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (odds-network agent)' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const items = parseRss(await r.text())
        .sort((a, b) => b.at - a.at)
        .slice(0, KEEP);
      if (items.length) {
        cache = { at: Date.now(), items };
        return items;
      }
    } catch {
      // try the next feed
    }
  }
  cache = { at: Date.now(), items: cache?.items ?? [] };
  return cache.items;
}
