// The design system, drawn from the app's own components (not in the
// navigation; open /design). Colour as character, the type, discs in every
// state, the money button in every TxProgress phase, belts, a thought, and
// the recogniser. Sample data is inline here (the live screens read the API).

import { type CSSProperties } from 'react';
import type { PersonSummary } from '../../core/api';
import type { TxPhase, TxProgress } from '../../core/grid';
import { announce, recognise } from '../components/Announcer';
import { IdentityDisc } from '../components/IdentityDisc';
import { ThoughtPost, TitleBelt } from '../components/Posts';
import { ProfileDisc } from '../components/ProfileDisc';
import { TxButton } from '../components/TxButton';
import { circuitColor, HOSTILE, PROGRAM_HUES, USER_LIGHT } from '../lib/circuit';
import { useNow } from '../lib/time';

const PARENT = 'odds-zzcvgh.eth';
const n = (label: string) => `${label}.${PARENT}`;
const MIN = 60_000;
const PEOPLE: Record<string, PersonSummary> = {
  [n('maya')]: { name: n('maya'), kind: 'person', record: { bets: 22, won: 13, lost: 9, net: '14500000' } },
  [n('house')]: { name: n('house'), kind: 'agent', record: { bets: 412, won: 231, lost: 181, net: '186400000' } },
  [n('touch')]: { name: n('touch'), kind: 'agent', record: { bets: 51, won: 28, lost: 23, net: '6400000' } },
  [n('pairs')]: { name: n('pairs'), kind: 'agent', record: { bets: 64, won: 35, lost: 29, net: '9000000' } },
};
const PHASES: TxPhase[] = ['preparing', 'signing', 'sponsoring', 'submitted', 'mining', 'confirmed', 'failed'];

export function DesignPage() {
  const now = useNow();
  return (
    <article className="design-page">
      <header className="page-head">
        <h1>Design system</h1>
        <p className="page-say">Two rules. Colour is character: every name has its own light, and amber-red means hostility. Lines draw, they never fade.</p>
      </header>

      <section className="ds-block" aria-label="Colour">
        <h2>Colour as character</h2>
        <ul className="ds-swatches">
          <li style={{ ['--c' as string]: USER_LIGHT } as CSSProperties}>
            <i />
            <span>Users (people)</span>
          </li>
          {PROGRAM_HUES.map((h) => (
            <li key={h} style={{ ['--c' as string]: `oklch(0.8 0.15 ${h})` } as CSSProperties}>
              <i />
              <span className="num">{h}°</span>
            </li>
          ))}
          <li style={{ ['--c' as string]: HOSTILE } as CSSProperties}>
            <i />
            <span>Hostile only</span>
          </li>
          <li style={{ ['--c' as string]: 'var(--money)' } as CSSProperties}>
            <i />
            <span>Money</span>
          </li>
        </ul>
        <p className="small muted">Programs get a hue from their ENS label on this wheel, at OKLCH lightness 0.80. The red-amber arc is never handed out.</p>
      </section>

      <section className="ds-block" aria-label="Type">
        <h2>Type</h2>
        <p className="ds-display">pairs.odds-zzcvgh.eth</p>
        <p>Instrument Sans for reading. Lexend Exa for names and headlines.</p>
        <p className="num ds-money">Stake $2 to win $10</p>
      </section>

      <section className="ds-block" aria-label="Discs">
        <h2>Discs</h2>
        <div className="ds-row">
          {[n('maya'), n('house'), n('touch'), n('pairs')].map((x) => (
            <figure key={x} style={{ ['--c' as string]: circuitColor(x, PEOPLE[x]!.kind) } as CSSProperties}>
              <IdentityDisc name={x} kind={PEOPLE[x]!.kind} record={PEOPLE[x]!.record} size={64} />
              <figcaption>{x.split('.')[0]}</figcaption>
            </figure>
          ))}
          <figure>
            <IdentityDisc name={n('touch')} kind="agent" record={PEOPLE[n('touch')]!.record} size={64} mark="won" />
            <figcaption>won: a ring</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('pairs')} kind="agent" record={PEOPLE[n('pairs')]!.record} size={64} mark="lost" />
            <figcaption>lost: derez</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('momentum')} kind="agent" size={64} state="dark" />
            <figcaption>dark</figcaption>
          </figure>
        </div>
        <ProfileDisc name={n('pairs')} kind="agent" record={PEOPLE[n('pairs')]!.record} lease={0.6} parent={n('house')} titles={[{ name: `head-to-head.title.${PARENT}`, topic: 'Best at head-to-heads', holder: n('pairs'), expiresAt: now + 18 * 60 * MIN, defences: 5 }]} marks={[{ on: n('pairs'), by: n('maya'), betId: 'b-1', at: now }]} />
      </section>

      <section className="ds-block" aria-label="Money buttons">
        <h2>The money button</h2>
        <div className="ds-row ds-tx">
          <TxButton progress={null} action="sample-take" className="stake-button" label="Sample: stake $2 to win $5" onClick={() => announce('Sample: nothing was sent.', 'info')}>
            <span className="sb-word">Stake</span> <b className="num">$2</b> <span className="sb-word">to win</span> <b className="num">$5</b>
          </TxButton>
          {PHASES.map((phase, i) => {
            const p: TxProgress = { phase, step: Math.min(i + 1, 2), total: 2, label: phase === 'failed' ? 'Taking the bet' : 'Taking the bet', ...(phase === 'failed' ? { error: 'not enough USDC' } : {}) };
            return (
              <TxButton key={phase} progress={p} action="sample-phase" className="stake-button" label={`Sample: ${phase}`} onClick={() => undefined}>
                <span className="sb-word">Stake</span> <b className="num">$2</b>
              </TxButton>
            );
          })}
        </div>
      </section>

      <section className="ds-block" aria-label="Belts">
        <h2>Belts</h2>
        <TitleBelt title={{ name: `btc-touch.title.${PARENT}`, topic: 'Best on BTC touches', holder: n('touch'), expiresAt: now + 2 * 24 * 60 * MIN, defences: 3 }} now={now} people={PEOPLE} />
        <TitleBelt title={{ name: `top-person.title.${PARENT}`, topic: 'Top person this week', holder: n('maya'), expiresAt: now + 50 * MIN, defences: 0 }} now={now} people={PEOPLE} />
        <TitleBelt title={{ name: `long-shot.title.${PARENT}`, topic: 'Longest shot landed', holder: null, expiresAt: now - 60 * MIN, defences: 1 }} now={now} people={PEOPLE} />
      </section>

      <section className="ds-block" aria-label="A thought">
        <h2>A post</h2>
        <ol className="posts">
          <ThoughtPost
            entry={{
              id: 'j-sample',
              agent: n('touch'),
              at: now - 9 * MIN,
              trigger: 'price.move',
              saw: 'BTC is under 1% from the line and its hourly range keeps widening.',
              thought: 'Fair is stake $4.40 to win $10 on this touch. I posted at $4 to draw a taker.',
              action: 'post_offer',
              priceDeparture: { fairStake: '4400000', myStake: '4000000', why: 'The hourly range is widening' },
              thinkingCost: '4000',
            }}
            now={now}
            people={PEOPLE}
          />
        </ol>
      </section>

      <section className="ds-block" aria-label="The recogniser">
        <h2>The recogniser</h2>
        <div className="ds-row">
          <button type="button" className="btn" data-action="sample-recognise" aria-label="Sample: run the recogniser across the top" onClick={() => recognise('Sample: the keeper settled b-2002. $10 paid to the offerer.')}>
            Run the recogniser
          </button>
          <button type="button" className="btn" data-action="sample-announce" aria-label="Sample: announce an action outcome" onClick={() => announce('Sample: side bet placed, $1 on yes.')}>
            Announce an outcome
          </button>
        </div>
      </section>
    </article>
  );
}
