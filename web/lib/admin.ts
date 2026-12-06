// The /control page's one way to reach the Worker's admin routes (D71): every call carries the team's token as
// `Authorization: Bearer`, and every answer comes back as one AdminResult the page logs, success or not.
// A route that does not exist yet (fixtures, or before the agents' endpoints land) is "not available yet (404)",
// never a crash. Kept free of DOM-only APIs so the Worker's tests can check the header.

export interface AdminResult<T = unknown> {
  method: 'GET' | 'POST';
  path: string;
  /** HTTP status, or 0 when the request never reached the Worker. */
  status: number;
  ok: boolean;
  /** The route is not there (404): show "not available yet". */
  missing: boolean;
  /** The JSON body (or text), when there is one. */
  body: T | null;
  /** One line for the log: "200 OK", "not available yet (404)", "token refused (401)". */
  summary: string;
  at: number;
}

type FetchLike = (
  input: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    credentials?: 'same-origin';
  },
) => Promise<Response>;

export function adminHeaders(token: string, json: boolean): Record<string, string> {
  return {
    authorization: `Bearer ${token.trim()}`,
    ...(json ? { 'content-type': 'application/json' } : {}),
  };
}

/** One admin request. Never throws: network failures come back with status 0. */
export async function adminCall<T = unknown>(fetchImpl: FetchLike, token: string, method: 'GET' | 'POST', path: string, body?: unknown): Promise<AdminResult<T>> {
  const at = Date.now();
  try {
    const res = await fetchImpl(path, {
      method,
      credentials: 'same-origin',
      headers: adminHeaders(token, body !== undefined),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    const missing = res.status === 404 && (typeof parsed !== 'object' || parsed === null || /not found/i.test(String((parsed as { error?: unknown }).error ?? '')));
    const err = typeof parsed === 'object' && parsed !== null && 'error' in parsed ? String((parsed as { error: unknown }).error) : null;
    const summary = res.ok ? `${res.status} OK` : missing ? 'not available yet (404)' : res.status === 401 ? 'token refused (401)' : `${res.status}${err ? `: ${err}` : ''}`;
    return {
      method,
      path,
      status: res.status,
      ok: res.ok,
      missing,
      body: parsed as T,
      summary,
      at,
    };
  } catch (e) {
    return {
      method,
      path,
      status: 0,
      ok: false,
      missing: false,
      body: null,
      summary: `no answer: ${e instanceof Error ? e.message : String(e)}`,
      at,
    };
  }
}
