// A champion crowned (data-variant="champion", gold): the holder, the citation
// in quotes, and the permanent name in the Hall.

import { Link } from 'react-router';
import type { Champion } from '../../../core/grid';
import { formatAgo } from '../../lib/time';
import { Card, CardAct, CardWho, Quote, Stamp } from '../Card';
import { ETHERSCAN_TX, kindIn, type People } from './data';

export function ChampionCard({ champion, now, people, rez }: { champion: Champion; now: number; people: People; rez?: boolean }) {
  const kind = kindIn(people, champion.holder, 'agent');
  return (
    <Card variant="champion" id={champion.name} state="crowned" data={{ holder: champion.holder, kind, rez: rez ? 'in' : undefined }}>
      <CardWho name={champion.holder} kind={kind} record={people[champion.holder]?.record ?? null} aside={<Stamp tone="gold">Hall</Stamp>} disc={{ mark: 'won' }} />
      <Quote by={champion.holder}>{champion.citation}</Quote>
      <CardAct
        line={
          <>
            Crowned {formatAgo(champion.at, now)}. A permanent name: <code className="champion-name num">{champion.name}</code>
            {champion.txHash && (
              <>
                {' '}
                <a className="tx-link num" href={`${ETHERSCAN_TX}${champion.txHash}`} target="_blank" rel="noreferrer" data-action="open-tx" aria-label={`Open the crowning transaction ${champion.txHash.slice(0, 10)} on Etherscan`}>
                  tx {champion.txHash.slice(0, 8)}…
                </a>
              </>
            )}
          </>
        }
      >
        <Link className="btn" data-tone="gold" to="/titles" data-action="open-titles" aria-label="Open the titles and the Hall">
          See the Hall
        </Link>
      </CardAct>
    </Card>
  );
}
