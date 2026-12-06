// Who is signed in, read from GET /api/me. Actions that need a session send
// the visitor to /signin?next=<here> instead of failing.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import type { MeResponse } from '../../core/api';
import { getJson, postJson } from './api';
import { viewerProp } from './house';

interface Session {
  me: MeResponse | null;
  loading: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

/** Also signed out on sign-out (e.g. Privy), registered by the wallet layer. */
const signOutHooks = new Set<() => Promise<void>>();
export function onSignOut(fn: () => Promise<void>): () => void {
  signOutHooks.add(fn);
  return () => signOutHooks.delete(fn);
}

const SessionContext = createContext<Session>({ me: null, loading: true, refresh: async () => {}, signOut: async () => {} });

export function SessionProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    try {
      setMe(await getJson<MeResponse>('/api/me'));
    } catch {
      setMe(null);
    } finally {
      setLoading(false);
    }
  }, []);
  const signOut = useCallback(async () => {
    await postJson('/api/logout', {});
    await Promise.all([...signOutHooks].map((fn) => fn().catch(() => undefined)));
    await refresh();
  }, [refresh]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Cyan is the viewer only (D81): the signed-in person's own colour property is set on the
  // page root, so their name and disc (and their agent's) turn cyan everywhere at once.
  const viewer = me?.user?.ensName ?? null;
  useEffect(() => {
    // Only a real ENS name: an unnamed viewer's empty or short-address label would match other unnamed people.
    if (!viewer || !viewer.endsWith('.eth')) return;
    const prop = viewerProp(viewer);
    document.documentElement.style.setProperty(prop, 'var(--you)');
    return () => {
      document.documentElement.style.removeProperty(prop);
    };
  }, [viewer]);
  return <SessionContext.Provider value={{ me, loading, refresh, signOut }}>{children}</SessionContext.Provider>;
}

export function useSession(): Session {
  return useContext(SessionContext);
}

/** The sign-in URL that comes back to the current page. */
export function signInHref(): string {
  return `/signin?next=${encodeURIComponent(location.pathname + location.search)}`;
}
