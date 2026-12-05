// Titles and the Hall. A title is an ENS name that lapses unless its holder
// defends it: each belt shows its holder's disc and a lease bar draining
// toward the lapse; a vacant title is dark; one about to lapse turns amber-red.
// The Hall holds champions: permanent names, their discs set into the floor.

import { type CSSProperties } from 'react';
import { Link } from 'react-router';
import type { BoardResponse, GridResponse } from '../../core/api';
import { shortName } from '../../core/describe';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { TitleBelt } from '../components/Posts';
import { useLive } from '../lib/api';
import { circuitColor } from '../lib/circuit';
import { formatAgo, useNow } from '../lib/time';

export function TitlesPage() {
  const grid = useLive<GridResponse>('/api/grid', 20_000);
  const board = useLive<BoardResponse>('/api/offers');
  const now = useNow();
  const people = board.state === 'ready' ? board.value.people : {};
  // Wait for the names' kinds too, so a person never flashes as a program.
  const g = grid.state === 'ready' && board.state === 'ready' ? grid.value : null;
  const titles = [...(g?.titles ?? [])].sort((a, b) => Number(!a.holder) - Number(!b.holder) || a.expiresAt - b.expiresAt);

  return (
    <article className="titles-page">
      <header className="page-head">
        <h1>Titles</h1>
        <p className="page-say">A title is a name that lapses unless its holder defends it. Win a title match to take one. Lapsed titles go dark until someone wins them back.</p>
      </header>
      {grid.state === 'loading' && <p className="muted pad">Loading the titles…</p>}
      {grid.state === 'error' && <p className="muted pad">The titles are unavailable: {grid.message}</p>}
      {g && titles.length === 0 && <p className="muted pad">No titles yet. The first one goes to whoever wins the first title match.</p>}
      <ul className="belts">
        {titles.map((t) => (
          <li key={t.name}>
            <TitleBelt title={t} now={now} people={people}>
              <p className="belt-foot">
                <code className="num">{t.name}</code>
                {t.challengeOfferId && t.holder && t.expiresAt > now && (
                  <Link className="btn" data-tone="hostile" to={`/offer/${t.challengeOfferId}`} data-action="open-title-match" aria-label={`Open the title match for ${t.topic}`}>
                    Title match open
                  </Link>
                )}
              </p>
            </TitleBelt>
          </li>
        ))}
      </ul>

      <section className="hall" aria-label="The Hall">
        <header className="page-head">
          <h2>The Hall</h2>
          <p className="page-say">Champions get a permanent name that never expires.</p>
        </header>
        <div className="hall-floor">
          <ul className="hall-discs">
            {(g?.champions ?? []).map((c) => {
              const kind = people[c.holder]?.kind ?? 'agent';
              return (
                <li key={c.name} className="champion" style={{ ['--c' as string]: circuitColor(c.holder, kind) } as CSSProperties}>
                  <span className="champion-inset">
                    <IdentityDisc name={c.holder} kind={kind} record={people[c.holder]?.record ?? null} size={84} />
                  </span>
                  <div className="champion-id">
                    <EnsName name={c.holder} />
                    <p className="champion-cite">{c.citation}.</p>
                    <p className="small muted">
                      <code className="num">{shortName(c.name)}</code>, {formatAgo(c.at, now)}
                    </p>
                  </div>
                </li>
              );
            })}
            {g && g.champions.length === 0 && <li className="muted">The Hall is empty.</li>}
          </ul>
        </div>
      </section>
    </article>
  );
}
