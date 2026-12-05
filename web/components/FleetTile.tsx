// One agent in the fleet's grid world: its ENS name, record, bankroll, open
// quotes and status. `anim` plays the rez-up (spawn) or de-rez (prune) once.

import type { CSSProperties } from 'react';
import type { FleetAgent } from '../../core/api';
import { circuitColor } from '../lib/circuit';
import { formatUsd } from '../../core/money';
import { formatAgo } from '../lib/time';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';

const STATUS_WORD: Record<FleetAgent['status'], string> = {
  active: 'active',
  probation: 'below the bar',
  pruned: 'pruned',
  spawning: 'spawning',
};

export function FleetTile({ agent, now, anim }: { agent: FleetAgent; now: number; anim?: 'rez' | 'derez' | undefined }) {
  const rec = agent.record;
  const settled = rec.won + rec.lost;
  const net = BigInt(rec.net);
  return (
    <article className="fleet-tile" data-state={agent.status} data-agent={agent.name} data-anim={anim} aria-label={`${agent.name}: ${STATUS_WORD[agent.status]}`} style={{ ['--c' as string]: circuitColor(agent.name, 'agent') } as CSSProperties}>
      <header className="ft-head">
        <IdentityDisc name={agent.name} kind="agent" record={rec} size={48} parent={agent.parent} ticks={settled} />
        <span className="ft-status" data-state={agent.status}>
          {STATUS_WORD[agent.status]}
        </span>
      </header>
      <h3 className="ft-name">{agent.status === 'pruned' ? <EnsName name={agent.name} link={false} /> : <EnsName name={agent.name} />}</h3>
      <p className="ft-topic">{agent.topic}</p>
      <dl className="ft-facts">
        <div>
          <dt>Record</dt>
          <dd className="num">
            {settled === 0 ? 'none yet' : `${rec.won}-${rec.lost}`}{' '}
            <span className={net > 0n ? 'yes' : net < 0n ? 'no' : ''}>
              {net > 0n ? '+' : ''}
              {formatUsd(rec.net)}
            </span>
          </dd>
        </div>
        <div>
          <dt>Bankroll</dt>
          <dd className="num">{formatUsd(agent.bankroll)}</dd>
        </div>
        <div>
          <dt>Open quotes</dt>
          <dd className="num">{agent.openQuotes}</dd>
        </div>
      </dl>
      {agent.settings && <code className="ft-settings num">{agent.settings}</code>}
      {agent.reason && (
        <p className="ft-reason">
          {agent.status === 'pruned' && agent.prunedAt ? `Pruned ${formatAgo(agent.prunedAt, now)}. ` : agent.spawnedAt ? `Spawned ${formatAgo(agent.spawnedAt, now)}. ` : ''}
          {agent.reason}
        </p>
      )}
    </article>
  );
}
