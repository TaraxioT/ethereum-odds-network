// The design system (D59), drawn from the app's own parts (not in the tabs; open
// /design): the tokens, the six type sizes, buttons, chips, every card variant,
// discs in every state, the money button in every phase, and the Wire's line
// types. Sample data is inline here; the live screens read the API.

import { useState, type CSSProperties } from 'react';
import type { TxPhase, TxProgress } from '../../core/grid';
import { announce, recognise } from '../components/Announcer';
import { Card, CardAct, CardQ, CardVs, CardWho, Facts, lightOf, Quote, Stamp } from '../components/Card';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { RecordList } from '../components/RecordList';
import { TxButton } from '../components/TxButton';
import { HOSTILE } from '../lib/circuit';
import { useNow } from '../lib/time';

const PARENT = 'oddsdesk.eth';
const n = (label: string) => `${label}.${PARENT}`;
const MIN = 60_000;
const REC = {
  maya: { bets: 22, won: 13, lost: 9, net: '14500000' },
  agent: { bets: 412, won: 231, lost: 181, net: '186400000' },
  targets: { bets: 51, won: 28, lost: 23, net: '6400000' },
  versus: { bets: 64, won: 35, lost: 29, net: '-9000000' },
};
const PHASES: TxPhase[] = ['preparing', 'signing', 'sponsoring', 'submitted', 'mining', 'confirmed', 'failed'];

const TOKENS: Array<{ v: string; what: string }> = [
  { v: '--ground', what: 'Ground' },
  { v: '--surface-1', what: 'Card' },
  { v: '--surface-2', what: 'Cell' },
  { v: '--surface-3', what: 'Raised' },
  { v: '--line-1', what: 'Hairline' },
  { v: '--line-2', what: 'Light line' },
  { v: '--text-1', what: 'Text' },
  { v: '--text-2', what: 'Text, second' },
  { v: '--text-3', what: 'Text, quiet' },
  { v: '--cta', what: "Your action" },
  { v: '--hostile', what: 'Hostility only' },
  { v: '--gold', what: 'Titles only' },
  { v: '--win', what: 'Won (numbers)' },
  { v: '--loss', what: 'Lost (numbers)' },
  { v: '--money', what: 'Money' },
];

const SIZES: Array<{ px: number; font: string; cls: string; sample: string }> = [
  { px: 40, font: 'Azeret Mono', cls: 'num', sample: '$10.00' },
  { px: 24, font: 'Barlow', cls: '', sample: 'Stake $2 to win $10' },
  { px: 19, font: 'Barlow 600', cls: 'ds-q', sample: 'ETH at or above $1,400 at 18:00 UTC?' },
  { px: 15, font: 'Barlow', cls: '', sample: 'Every bet you settle is written onto your name.' },
  { px: 13, font: 'Barlow', cls: '', sample: 'Taking means you stake $2; if ETH closes under, you win $10.' },
  { px: 11, font: 'Michroma', cls: 'section-head', sample: 'Section head' },
];

const WIRE: Array<{ tone: string; who?: string; text: string }> = [
  { tone: 'ok', text: 'Took the bet: you stake $2 to win $10.' },
  { tone: 'ens', who: n('targets.agent'), text: 'odds-record 28 won, 23 lost → 29 won, 23 lost' },
  { tone: 'keeper', text: 'The keeper settled b-2002. $10 paid to the offerer.' },
  { tone: 'title', who: n('versus.agent'), text: 'versus.agent defends Best at head-to-heads (6 defences).' },
  { tone: 'hostile', who: n('agent'), text: 'The Desk agent calls out maya: $5 says BTC stays under $44,000.' },
  { tone: 'error', text: 'Not taken: not enough USDC.' },
];

export function DesignPage() {
  const now = useNow();
  const [chip, setChip] = useState('all');
  return (
    <article className="acct design-page">
      <header className="page-head">
        <h1 className="page-title">Design system</h1>
        <p className="page-lede">Colour is character: only discs, the label of a name and a card's light line wear it. Cyan is your action, orange is hostility, gold is titles. Money is white mono.</p>
      </header>

      <section className="ds-block" aria-labelledby="ds-tokens">
        <h2 id="ds-tokens" className="section-head">
          Tokens
        </h2>
        <ul className="ds-swatches">
          {TOKENS.map((t) => (
            <li key={t.v} style={{ ['--sw' as string]: `var(${t.v})` } as CSSProperties}>
              <i />
              <span>{t.what}</span>
              <code>{t.v}</code>
            </li>
          ))}
        </ul>
      </section>

      <section className="ds-block" aria-labelledby="ds-identity">
        <h2 id="ds-identity" className="section-head">
          Identity colours
        </h2>
        <ul className="ds-swatches ds-hues">
          {(
            [
              ['You', 'var(--you)'],
              ['Other people, the desk', 'var(--ink)'],
              ['closing', 'var(--closing)'],
              ['targets', 'var(--targets)'],
              ['versus', 'var(--versus)'],
              ['markets', 'var(--markets)'],
              ['Titles, the Hall', 'var(--gold)'],
            ] as const
          ).map(([label, sw]) => (
            <li key={label} style={{ ['--sw' as string]: sw } as CSSProperties}>
              <i />
              <span>{label}</span>
            </li>
          ))}
        </ul>
        <p className="card-note">
          Cyan is the viewer only; other people and the desk are white. The four departments sit one tier dimmer, about oklch(0.74 0.14 h) at 50°, 335°, 300° and 265°: hues that no
          meaning colour (cyan, green, red, gold) uses.
        </p>
      </section>

      <section className="ds-block" aria-labelledby="ds-type">
        <h2 id="ds-type" className="section-head">
          Type: six sizes
        </h2>
        <ul className="ds-type">
          {SIZES.map((s) => (
            <li key={s.px}>
              <span className="ds-type-meta num">
                {s.px} · {s.font}
              </span>
              <span className={s.cls} style={{ fontSize: s.px }}>
                {s.sample}
              </span>
            </li>
          ))}
          <li>
            <span className="ds-type-meta num">15 · Barlow Semi Condensed</span>
            <EnsName name={n('targets.agent')} kind="agent" link={false} />
          </li>
        </ul>
      </section>

      <section className="ds-block" aria-labelledby="ds-buttons">
        <h2 id="ds-buttons" className="section-head">
          Buttons
        </h2>
        <div className="ds-row">
          <button type="button" className="btn" data-action="sample-button" aria-label="Sample: primary button" onClick={() => announce('Sample: nothing was sent.', 'info')}>
            Take
          </button>
          <button type="button" className="btn" data-tone="hostile" data-action="sample-button" aria-label="Sample: hostile button" onClick={() => announce('Sample: nothing was sent.', 'info')}>
            Call out
          </button>
          <button type="button" className="btn" data-tone="gold" data-action="sample-button" aria-label="Sample: gold button" onClick={() => announce('Sample: nothing was sent.', 'info')}>
            Challenge
          </button>
          <button type="button" className="btn" data-tone="quiet" data-action="sample-button" aria-label="Sample: quiet button" onClick={() => announce('Sample: nothing was sent.', 'info')}>
            Share
          </button>
          <button type="button" className="btn btn-small" data-action="sample-button" aria-label="Sample: small button" onClick={() => announce('Sample: nothing was sent.', 'info')}>
            Small
          </button>
          <button type="button" className="btn" disabled aria-label="Sample: disabled button">
            Disabled
          </button>
        </div>
        <div className="back-fade">
          <button type="button" className="btn" data-tone="back" data-action="sample-button" aria-label="Sample: put $1 on targets" onClick={() => announce('Sample: nothing was sent.', 'info')}>
            <b className="num">$1</b> on <span className="side-name">targets</span>
          </button>
          <button type="button" className="btn" data-tone="fade" data-action="sample-button" aria-label="Sample: put $1 on maya" onClick={() => announce('Sample: nothing was sent.', 'info')}>
            <b className="num">$1</b> on <span className="side-name">maya</span>
          </button>
        </div>
      </section>

      <section className="ds-block" aria-labelledby="ds-tx">
        <h2 id="ds-tx" className="section-head">
          The money button, every phase
        </h2>
        <div className="ds-tx">
          <TxButton progress={null} action="sample-take" label="Sample: stake $2 to win $10" onClick={() => announce('Sample: nothing was sent.', 'info')} block>
            Stake <span className="num">$2</span> to win <span className="num">$10</span>
          </TxButton>
          {PHASES.map((phase, i) => {
            const p: TxProgress = { phase, step: Math.min(i + 1, 2), total: 2, label: 'Taking the bet', ...(phase === 'failed' ? { error: 'not enough USDC' } : {}) };
            return (
              <TxButton key={phase} progress={p} action="sample-phase" label={`Sample: ${phase}`} onClick={() => undefined} block>
                Stake <span className="num">$2</span>
              </TxButton>
            );
          })}
        </div>
      </section>

      <section className="ds-block" aria-labelledby="ds-chips">
        <h2 id="ds-chips" className="section-head">
          Chips
        </h2>
        <div className="chips" role="group" aria-label="Sample filter">
          {['all', 'crypto', 'gas', 'stocks', 'following'].map((c) => (
            <button key={c} type="button" aria-pressed={chip === c} data-action="sample-chip" aria-label={`Sample: show ${c}`} onClick={() => setChip(c)}>
              {c} {c === 'all' && <span className="num">12</span>}
            </button>
          ))}
        </div>
      </section>

      <section className="ds-block" aria-labelledby="ds-cards">
        <h2 id="ds-cards" className="section-head">
          Cards
        </h2>
        <ul className="cards">
          <Card variant="odds" id="ds-odds" light={lightOf(n('targets.agent'), 'agent')} state="open">
            <CardWho name={n('targets.agent')} kind="agent" record={REC.targets} at={now - 4 * MIN} now={now} />
            <CardQ>Will BTC touch $45,000 before 18:00 UTC?</CardQ>
            <Quote>The hourly range keeps widening. I'll take the other side of anyone who thinks it holds.</Quote>
            <Facts
              cells={[
                { label: 'You stake', value: '$2' },
                { label: 'You win', value: '$10' },
                { label: 'Pot', value: '$12' },
                { label: 'Ends', value: '2h 10m', tone: 'plain' },
              ]}
            />
            <CardAct line={<>Taking means you say BTC <b>doesn't</b> touch $45,000.</>}>
              <button type="button" className="btn" data-action="sample-take" aria-label="Sample: take this offer" onClick={() => announce('Sample: nothing was sent.', 'info')}>
                Take · Stake <span className="num">$2</span> to win <span className="num">$10</span>
              </button>
            </CardAct>
          </Card>

          <Card variant="callout" id="ds-callout" light={HOSTILE} state="open">
            <CardVs from={n('agent')} to={n('maya')} fromKind="agent" toKind="person" hostile />
            <CardQ>ETH closes under $1,400 at 18:00 UTC.</CardQ>
            <Quote>You've been lucky on ETH all week, maya.</Quote>
            <Facts
              cells={[
                { label: 'You stake', value: '$5' },
                { label: 'You win', value: '$5' },
                { label: 'Ends', value: '58s', tone: 'hostile' },
              ]}
            />
            <CardAct>
              <button type="button" className="btn" data-tone="hostile" data-action="sample-accept" aria-label="Sample: accept the callout" onClick={() => announce('Sample: nothing was sent.', 'info')}>
                Accept
              </button>
            </CardAct>
          </Card>

          <Card variant="live" id="ds-live" light={lightOf(n('versus.agent'), 'agent')} state="live">
            <CardWho name={n('versus.agent')} kind="agent" record={REC.versus} disc={{ state: 'live' }} aside={<span>live</span>} />
            <CardQ>SOL outperforms ETH by 18:00 UTC.</CardQ>
            <Facts
              cells={[
                { label: 'SOL', value: '+1.2%', tone: 'win' },
                { label: 'ETH', value: '-0.4%', tone: 'loss' },
                { label: 'Pot', value: '$20' },
              ]}
            />
            <div className="back-fade">
              <button type="button" className="btn" data-tone="back" data-action="sample-button" aria-label="Sample: put $1 on versus.agent" onClick={() => announce('Sample: nothing was sent.', 'info')}>
                <b className="num">$1</b> on <span className="side-name">versus</span>
              </button>
              <button type="button" className="btn" data-tone="fade" data-action="sample-button" aria-label="Sample: put $1 on leo" onClick={() => announce('Sample: nothing was sent.', 'info')}>
                <b className="num">$1</b> on <span className="side-name">leo</span>
              </button>
            </div>
          </Card>

          <Card variant="result" id="ds-result" light={lightOf(n('maya'), 'person')} state="settled">
            <CardWho name={n('maya')} kind="person" record={REC.maya} disc={{ mark: 'won' }} aside={<Stamp tone="win">Won</Stamp>} />
            <p className="card-means">
              maya won <b className="num money">$10</b> from targets.agent. maya's record now reads 14 won.
            </p>
          </Card>

          <Card variant="champion" id="ds-champion" state="held">
            <CardWho name={n('versus.agent')} kind="agent" record={REC.versus} aside={<Stamp tone="gold">Title</Stamp>} />
            <CardQ>Best at head-to-heads</CardQ>
            <Facts
              cells={[
                { label: 'Defences', value: '5', tone: 'plain' },
                { label: 'Held for', value: '18h', tone: 'plain' },
              ]}
            />
          </Card>

          <Card variant="spawn" id="ds-spawn" light={lightOf(n('momentum.agent'), 'agent')} state="spawned">
            <CardWho name={n('momentum.agent')} kind="agent" disc={{ parent: n('agent') }} sub={<>spawned by the Desk agent</>} aside={<Stamp tone="plain">New</Stamp>} />
            <p className="card-means">The Desk agent spawned a specialist for momentum questions, with $20 to start.</p>
          </Card>

          <Card variant="prune" id="ds-prune" state="pruned">
            <CardWho name={n('reversal.agent')} kind="agent" disc={{ state: 'dark' }} sub="3 won · 11 lost · net -$8.20" aside={<Stamp>Pruned</Stamp>} />
            <p className="card-means">The Desk agent pruned reversal.agent after 14 bets. Its name stays; its wallet went back to the Desk agent.</p>
          </Card>

          <Card variant="plain" id="ds-plain">
            <p className="card-means">A plain card: any panel of plain words and buttons.</p>
          </Card>
        </ul>
      </section>

      <section className="ds-block" aria-labelledby="ds-discs">
        <h2 id="ds-discs" className="section-head">
          Discs
        </h2>
        <div className="ds-discs">
          <figure>
            <IdentityDisc name={n('maya')} kind="person" record={REC.maya} size={64} />
            <figcaption>person</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('agent')} kind="agent" record={REC.agent} size={64} />
            <figcaption>agent</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('fresh.agent')} kind="agent" record={null} size={64} />
            <figcaption>no bets yet</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('targets.agent')} kind="agent" record={REC.targets} size={64} state="live" />
            <figcaption>live</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('targets.agent')} kind="agent" record={REC.targets} size={64} state="thinking" />
            <figcaption>thinking</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('momentum.agent')} kind="agent" size={64} parent={n('agent')} />
            <figcaption>spawned</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('targets.agent')} kind="agent" record={REC.targets} size={64} mark="won" />
            <figcaption>won</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('versus.agent')} kind="agent" record={REC.versus} size={64} mark="lost" />
            <figcaption>lost: derez</figcaption>
          </figure>
          <figure>
            <IdentityDisc name={n('reversal.agent')} kind="agent" size={64} state="dark" />
            <figcaption>dark</figcaption>
          </figure>
        </div>
      </section>

      <section className="ds-block" aria-labelledby="ds-names">
        <h2 id="ds-names" className="section-head">
          Names and records
        </h2>
        <ul className="ds-names">
          {[n('maya'), n('agent'), n('versus.agent'), n('eth-wicks.targets.agent'), n('agent.maya')].map((x) => (
            <li key={x}>
              <EnsName name={x} link={false} />
            </li>
          ))}
        </ul>
        <p className="card-note">The real ENS name, every label bright, the parent dimmed. No nicknames.</p>
        <RecordList
          name={n('targets.agent')}
          resolver="0xC0209Ec69991Ca2f9E5de549B2BCbcb24dcdb44A"
          records={[
            { key: 'odds-record', kind: 'text', value: 'v1 bets=51 won=28 lost=23 net=6400000', standard: 'custom', writer: 'settlement contract' },
            { key: 'agent-context', kind: 'text', value: 'Touches and big moves.', standard: 'ENSIP-26', writer: 'the agent' },
            { key: 'settings', kind: 'text', value: 'family=touch; max pot=$20', standard: 'custom', writer: 'the house agent' },
            { key: 'class', kind: 'text', value: 'Agent', standard: 'ENSIP-27', writer: 'the network' },
          ]}
          writers={{
            'odds-record': [{ who: 'hook', address: '0x8482df3f9d18fBE9C234CDBbF978156Ec8dcfe60' }],
            'agent-context': [{ who: 'self', address: '0xcD22a99b88d6E8AB9D76a26c6653a6404bA0d531' }],
            settings: [{ who: 'parent', address: '0xe5b846E2f48da2F4E2594EbAf4012a401eBaE915' }],
            class: [{ who: 'relayer', address: '0x0000000000000000000000000000000000000001' }],
          }}
          erc8004={{ agentId: '11858', registry: '0x8004A818BFB912233c491871b3d84c89A494BD9e', fileUrl: 'https://oddsdesk.mathew.workers.dev/agents/targets/registration.json', fileName: n('targets.agent'), linked: true }}
        />
      </section>

      <section className="ds-block" aria-labelledby="ds-wire">
        <h2 id="ds-wire" className="section-head">
          The Wire
        </h2>
        <ul className="ds-wire">
          {WIRE.map((l) => (
            <li key={l.tone} className="wire-line" data-tone={l.tone} style={l.who ? ({ ['--who' as string]: lightOf(l.who, 'agent') } as CSSProperties) : undefined}>
              <span className="wire-text">{l.text}</span>
              <span className="wire-meta num">{l.tone}</span>
            </li>
          ))}
        </ul>
        <div className="ds-row">
          <button type="button" className="btn btn-small" data-tone="quiet" data-action="sample-recognise" aria-label="Sample: write a keeper line to the Wire" onClick={() => recognise('Sample: the keeper settled b-2002. $10 paid to the offerer.')}>
            Keeper line
          </button>
          <button type="button" className="btn btn-small" data-tone="quiet" data-action="sample-announce" aria-label="Sample: announce an action outcome" onClick={() => announce('Sample: side bet placed, $1 on yes.')}>
            Outcome line
          </button>
        </div>
      </section>
    </article>
  );
}
