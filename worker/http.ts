// Small HTTP helpers shared by the Worker routes.

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('content-type', 'application/json; charset=utf-8');
  if (!headers.has('cache-control')) headers.set('cache-control', 'no-store');
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function error(status: number, message: string): Response {
  return json({ ok: false, error: message }, { status });
}

/**
 * Constant-time check of a bearer token against the expected secret.
 * Both sides are hashed first so the comparison runs on equal-length buffers.
 */
export async function bearerMatches(request: Request, expected: string | undefined): Promise<boolean> {
  if (!expected) return false;
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(match[1]!.trim())),
    crypto.subtle.digest('SHA-256', enc.encode(expected)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}

/** fetch with a timeout that never throws on timeout; returns null instead. */
export async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 3_000,
): Promise<Response | null> {
  try {
    return await fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return null;
  }
}
