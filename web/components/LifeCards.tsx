// Births and deaths in the fleet (D67, D71). A compact obituary card when the review prunes an agent (its
// cause in money, its last words, a link to the full obituary) and a birth card when it regrows one ("Born:
// sol-steady.targets.agent.oddsdesk.eth · gen 1 · copied from targets · model Sonnet 5.5 → GLM-5.3 · low").
// FleetLives lists the newest of both, for the Live tab and the Titles tab's Family.

import { Link } from 'react-router';
import type { FleetResponse, ObituariesResponse } from '../../core/api';
import { brainLabel, type Birth, type Obituary } from '../../core/genome';
import { useLive } from '../lib/api';
import { birthLine, causeWords, scoreWords } from '../lib/lives';
import { useNow } from '../lib/time';
import { Card, CardAct, CardWho, Quote, Stamp, lightOf } from './Card';
import { EnsName } from './EnsName';

export function ObituaryCard({ obituary: o, now, as = 'li' }: { obituary: Obituary; now: number; as?: 'li' | 'article' }) {
  return (
    <Card variant="prune" as={as} id={o.agent} state="pruned" light={lightOf(o.agent, 'agent')} className="life-card" data={{ life: 'obituary', agent: o.agent }} label={`Obituary: ${o.agent}`}>
      <CardWho
        name={o.agent}
        kind="agent"
        disc={{ state: 'dark', mark: 'lost', parent: o.parent }}
        sub={`gen ${o.generation} · ${brainLabel(o.genome)} · ${o.record.won} won · ${o.record.lost} lost`}
        at={o.diedAt}
        now={now}
      />
      <p className="life-head">
        <Stamp tone="hostile">Pruned</Stamp>
        <span className="num">{scoreWords(o)}</span>
      </p>
      <p className="life-cause">{causeWords(o)}</p>
      <Quote by={o.agent}>{o.lastWords}</Quote>
      <CardAct
        line={
          o.successor ? (
            <>
              Born in its place: <EnsName name={o.successor} kind="agent" />.
            </>
          ) : (
            'Its name is not renewed.'
          )
        }
      >
        <Link className="btn btn-small" data-tone="quiet" to={`/obituary/${o.agent}`} data-action="open-obituary" aria-label={`Read the obituary of ${o.agent}`}>
          Read the obituary
        </Link>
      </CardAct>
    </Card>
  );
}

export function BirthCard({ agent, birth: b, at, now, as = 'li' }: { agent: string; birth: Birth; at: number | null; now: number; as?: 'li' | 'article' }) {
  return (
    <Card variant="spawn" as={as} id={agent} state="born" light={lightOf(agent, 'agent')} className="life-card" data={{ life: 'birth', agent }} label={birthLine(agent, b)}>
      <CardWho
        name={agent}
        kind="agent"
        disc={{ parent: b.inheritedFrom }}
        sub={`gen ${b.generation} · ${brainLabel(b.genome)} · edge ${b.genome.edgeCents}¢ a dollar`}
        {...(at !== null ? { at, now } : {})}
      />
      <p className="life-head">
        <Stamp tone="plain">Born</Stamp>
        <span>{birthLine(agent, b)}</span>
      </p>
      {b.replaces && (
        <p className="life-cause">
          In place of <EnsName name={b.replaces} kind="agent" />, pruned at the same review.{' '}
          <Link to={`/obituary/${b.replaces}`} data-action="open-obituary" aria-label={`Read the obituary of ${b.replaces}`}>
            Its obituary
          </Link>
        </p>
      )}
      <Quote by={agent}>{b.genome.thesis}</Quote>
    </Card>
  );
}

type Life = { kind: 'obituary'; at: number; obituary: Obituary } | { kind: 'birth'; at: number; agent: string; birth: Birth };

/** The newest births and obituaries, newest first. Nothing is drawn when there are none. */
export function FleetLives({ limit = 4, withinMs, title = 'Births and deaths' }: { limit?: number; withinMs?: number; title?: string }) {
  const obits = useLive<ObituariesResponse>('/api/obituaries', 30_000);
  const fleet = useLive<FleetResponse>('/api/fleet', 30_000);
  const now = useNow();
  const lives: Life[] = [
    ...(obits.state === 'ready'
      ? obits.value.obituaries.map((o): Life => ({
          kind: 'obituary',
          at: o.diedAt,
          obituary: o,
        }))
      : []),
    ...(fleet.state === 'ready'
      ? fleet.value.agents
          .filter((a) => a.birth && a.spawnedAt)
          .map((a): Life => ({
            kind: 'birth',
            at: a.spawnedAt!,
            agent: a.name,
            birth: a.birth!,
          }))
      : []),
  ]
    .filter((l) => withinMs === undefined || now - l.at <= withinMs)
    .sort((a, b) => b.at - a.at)
    .slice(0, limit);
  if (lives.length === 0) return null;
  return (
    <section className="lives" aria-label={title} data-state={obits.state}>
      <header className="home-head">
        <h2 className="section-head">{title}</h2>
        <Link to="/tree" className="lives-tree" data-action="open-tree-lives" aria-label="Open the ENS tree: every name under oddsdesk.eth">
          ENS tree ›
        </Link>
      </header>
      <ol className="cards">
        {lives.map((l) =>
          l.kind === 'obituary' ? (
            <ObituaryCard key={`o:${l.obituary.agent}`} obituary={l.obituary} now={now} />
          ) : (
            <BirthCard key={`b:${l.agent}`} agent={l.agent} birth={l.birth} at={l.at} now={now} />
          ),
        )}
      </ol>
    </section>
  );
}
