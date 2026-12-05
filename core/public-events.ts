// Which events the public board shows. Keeper attempts and agents' internal
// errors stay in the event log (GET /api/feed?all=1, MCP get_events) and in
// /admin/status, but the live feed and the board never show them.

import type { EventEnvelope } from './events';

export function isPublicEvent(e: Pick<EventEnvelope, 'type' | 'data'>): boolean {
  if (e.type === 'keeper.attempt') return false;
  if (e.type === 'agent.action') {
    const d = e.data as { action?: string; reason?: string };
    if (d.action === 'error' || / failed: /.test(d.reason ?? '')) return false;
  }
  return true;
}
