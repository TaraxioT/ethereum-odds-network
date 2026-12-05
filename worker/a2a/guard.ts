// Which URLs the network will send a message to when an ENS `agent-endpoint[a2a]` points
// outside it: https only, and never a loopback, private, link-local or internal host. Pure (no
// DNS): a hostname that resolves to a private address is not caught here; Workers' outbound
// fetch does not reach private networks either way.

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/** Hostnames that name the local machine or a private network. */
const PRIVATE_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp'];

function ipv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

/** 0/8, 10/8, 127/8, 169.254/16, 172.16/12, 192.168/16, 100.64/10, plus broadcast and multicast. */
function privateV4([a, b]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    a! >= 224
  );
}

/** ::1, ::, fc00::/7, fe80::/10, and IPv4-mapped private addresses. */
function privateV6(host: string): boolean {
  const h = host.toLowerCase();
  if (h === '::1' || h === '::') return true;
  const first = h.split(':')[0] ?? '';
  if (/^f[cd][0-9a-f]{0,2}$/.test(first) && first.length === 4) return true; // fc00::/7
  if (/^fe[89ab][0-9a-f]$/.test(first)) return true; // fe80::/10
  const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(h);
  if (mapped) {
    const v4 = ipv4(mapped[1]!);
    return v4 ? privateV4(v4) : true;
  }
  return false;
}

/** Is this URL a public https address the network may POST to? */
export function checkPublicHttpsUrl(raw: string): UrlCheck {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a URL' };
  }
  if (url.protocol !== 'https:') return { ok: false, reason: 'https only' };
  if (url.username || url.password) return { ok: false, reason: 'no credentials in the URL' };
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return { ok: false, reason: 'no host' };
  if (host.startsWith('[') || host.includes(':')) {
    const v6 = host.replace(/^\[|\]$/g, '');
    return privateV6(v6) ? { ok: false, reason: 'a private or loopback IPv6 address' } : { ok: false, reason: 'IP literals are not accepted; use a hostname' };
  }
  const v4 = ipv4(host);
  if (v4) return privateV4(v4) ? { ok: false, reason: 'a private or loopback IPv4 address' } : { ok: false, reason: 'IP literals are not accepted; use a hostname' };
  // Other numeric spellings of an address (0x7f.1, 2130706433, 127.1).
  if (/^[0-9.]+$/.test(host) || /^0x[0-9a-f.]+$/i.test(host) || /(^|\.)0x[0-9a-f]+(\.|$)/i.test(host)) return { ok: false, reason: 'a numeric host' };
  if (host === 'localhost' || PRIVATE_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, reason: 'a local or internal host' };
  if (!host.includes('.')) return { ok: false, reason: 'a single-label host' };
  if (url.port && url.port !== '443') return { ok: false, reason: 'only the default https port' };
  return { ok: true, url };
}
