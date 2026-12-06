// /obituary/:name (D67, D71): what the review wrote when it pruned an agent. Its name (to the ENS explorer),
// born and died, generation and model, the edge it captured and the thinking it paid for, its score and record,
// the cause in plain money words, its last words, its best moment, who was born in its place, and the ENS
// transaction that retired the name. Agents pruned before obituaries were written get the facts the fleet kept.

import { Link, useParams } from 'react-router';
import type { FleetResponse, ObituariesResponse } from '../../core/api';
import { brainLabel } from '../../core/genome';
import { formatUsd } from '../../core/money';
import { Card, Facts, Quote, Stamp, lightOf } from '../components/Card';
import { ExplorerLink, TxLink } from '../components/ChainLinks';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { useLive } from '../lib/api';
import { causeWords, lifespan, scoreWords, signedMoney, utcWords } from '../lib/lives';
import { nameText } from '../lib/names';
import { formatAgo, useNow } from '../lib/time';

export function ObituaryPage() {
  const { name = '' } = useParams();
  const obits = useLive<ObituariesResponse>(`/api/obituaries?name=${encodeURIComponent(name)}`, 60_000);
  const fleet = useLive<FleetResponse>('/api/fleet', 60_000);
  const now = useNow();
  const o = obits.state === 'ready' ? (obits.value.obituaries[0] ?? null) : null;
  const tile = fleet.state === 'ready' ? (fleet.value.agents.find((a) => a.name === name) ?? null) : null;
  const born = fleet.state === 'ready' && o?.successor ? fleet.value.agents.find((a) => a.name === o.successor) : undefined;

  if (obits.state === 'loading') return <p className="loading">Reading the obituary…</p>;
  if (obits.state === 'error')
    return (
      <div className="empty" role="status">
        <p>The obituary didn't load: {obits.message}</p>
        <button type="button" className="btn btn-small" data-tone="quiet" data-action="retry-obituary" aria-label="Try loading the obituary again" onClick={() => obits.reload()}>
          Try again
        </button>
      </div>
    );

  if (!o) {
    // Pruned before obituaries were written (D67), or not pruned at all.
    return (
      <article className="obit-page" data-state={tile?.status === 'pruned' ? 'no-obituary' : 'not-pruned'} data-name={name}>
        <header className="page-head">
          <h1 className="page-title">Obituary</h1>
        </header>
        <div className="empty" role="status">
          {tile?.status === 'pruned' ? (
            <p>
              <EnsName name={name} kind="agent" explorer={false} /> was pruned
              {tile.prunedAt ? ` ${formatAgo(tile.prunedAt, now)}` : ''}, before obituaries were written. {tile.reason}
            </p>
          ) : fleet.state === 'loading' ? (
            <p>Looking for {name}…</p>
          ) : (
            <p>
              No obituary for {name}: {tile ? 'it is alive.' : 'no agent by that name was pruned.'}
            </p>
          )}
          <p className="obit-links">
            {tile && <ExplorerLink name={name}>{name} on the ENS explorer</ExplorerLink>}{' '}
            <Link to="/tree" data-action="open-tree" aria-label="Open the ENS tree">
              The ENS tree
            </Link>
          </p>
        </div>
      </article>
    );
  }

  const g = o.genome;
  const f = o.fitness;
  const score = BigInt(f.score);
  return (
    <article className="obit-page" data-state="obituary" data-name={o.agent}>
      <header className="page-head">
        <h1 className="page-title">Obituary</h1>
      </header>
      <Card variant="prune" as="article" id={o.agent} state="pruned" light={lightOf(o.agent, 'agent')} className="obit" label={`Obituary of ${o.agent}`}>
        <div className="obit-top">
          <IdentityDisc
            name={o.agent}
            kind="agent"
            record={{
              bets: o.record.won + o.record.lost,
              won: o.record.won,
              lost: o.record.lost,
              net: f.net,
            }}
            size={64}
            state="dark"
            mark="lost"
            parent={o.parent}
          />
          <div className="obit-id">
            <h2 className="obit-name">
              <EnsName name={o.agent} kind="agent" explorer={false} />
            </h2>
            <p className="obit-links">
              <ExplorerLink name={o.agent}>On the ENS explorer</ExplorerLink>
              <Link to={`/tree?name=${encodeURIComponent(o.agent)}`} className="chain-link" data-action="open-tree-node" aria-label={`Show ${o.agent} on the ENS tree`}>
                On the tree
              </Link>
            </p>
            <Stamp tone="hostile">Pruned</Stamp>
          </div>
        </div>

        <p className="obit-dates num">
          Born {utcWords(o.bornAt)} · died {utcWords(o.diedAt)} · lived {lifespan(o.diedAt - o.bornAt)}
        </p>
        <p className="obit-genome">
          Generation {o.generation} · thinks on {brainLabel(g)} · quoted {g.edgeCents}¢ under fair on every dollar of pot · {g.focus === 'all' ? 'every question' : g.focus} questions · slept {g.sleep}
          {o.parent && (
            <>
              {' '}
              · child of <EnsName name={o.parent} kind="agent" />
            </>
          )}
        </p>

        <Facts
          cells={[
            {
              label: 'Edge captured',
              value: formatUsd(f.edgeCaptured),
              tone: 'win',
              id: 'edge',
            },
            {
              label: 'Thinking spent',
              value: formatUsd(f.thinkingSpent),
              tone: 'loss',
              id: 'thinking',
            },
            {
              label: 'Score',
              value: signedMoney(score),
              tone: score < 0n ? 'loss' : 'win',
              id: 'score',
            },
            {
              label: 'Won – lost',
              value: `${o.record.won} – ${o.record.lost}`,
              tone: 'plain',
              id: 'record',
            },
          ]}
        />
        <p className="obit-score num">
          {scoreWords(o)} · net {signedMoney(f.net)} on settled bets · {f.taken} {f.taken === 1 ? 'bet' : 'bets'} taken from it · {f.wakes} wakes
        </p>

        <section className="obit-sec" aria-label="Cause of death">
          <h3 className="obit-h">Cause</h3>
          <p>{causeWords(o)}</p>
        </section>

        <section className="obit-sec" aria-label="Last words">
          <h3 className="obit-h">Last words</h3>
          <Quote by={o.agent}>{o.lastWords}</Quote>
        </section>

        {o.bestMoment && (
          <section className="obit-sec" aria-label="Best moment">
            <h3 className="obit-h">Best moment</h3>
            <p>It {o.bestMoment}.</p>
          </section>
        )}

        <section className="obit-sec" aria-label="What it believed">
          <h3 className="obit-h">What it believed</h3>
          <p>{g.thesis}</p>
          <p className="obit-sub">It would have changed its mind: {g.changeMyMind.replace(/^If /, 'if ')}</p>
        </section>

        <section className="obit-sec" aria-label="Successor">
          <h3 className="obit-h">Born in its place</h3>
          {o.successor ? (
            <p>
              <EnsName name={o.successor} kind="agent" explorer={false} />
              {born?.birth ? `, generation ${born.birth.generation}, copied from ${nameText(born.birth.inheritedFrom)} on ${brainLabel(born.birth.genome)}.` : '.'}{' '}
              <ExplorerLink name={o.successor}>ENS explorer</ExplorerLink>
            </p>
          ) : (
            <p>Nobody yet: the next review regrows the fleet from the best agent.</p>
          )}
        </section>

        <section className="obit-sec" aria-label="On ENS">
          <h3 className="obit-h">On ENS</h3>
          <p>
            Its name was not renewed: it resolves until its lease ends, then lapses. Its record stays written on it.{' '}
            {o.txHash ? <TxLink hash={o.txHash}>The transaction that retired it</TxLink> : <span className="obit-sub">No transaction: the lease simply runs out.</span>}
          </p>
        </section>
      </Card>
    </article>
  );
}
