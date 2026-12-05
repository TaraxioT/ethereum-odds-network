// The design system: every real component in its main states, drawn from the
// app's own code. "Replay motion" remounts everything so entrances play again.
// Sample data is inline here (the live screens read only the API).

import { useMemo, useState } from 'react';
import type { PersonSummary } from '../../core/api';
import type { Bet, Offer, Party, SidePool as Pool } from '../../core/types';
import { announce } from '../components/Announcer';
import { BetLane, type LaneItem } from '../components/BetLane';
import { Countdown } from '../components/Countdown';
import { DeadlineHorizon } from '../components/DeadlineHorizon';
import { EnsName } from '../components/EnsName';
import { EventRail } from '../components/EventRail';
import { IdentityDisc } from '../components/IdentityDisc';
import { MoneyQuote } from '../components/MoneyQuote';
import { PriceTrail, type Series } from '../components/PriceTrail';
import { QuoteButton } from '../components/QuoteButton';
import { SettlementBurst } from '../components/SettlementBurst';
import { SidePool } from '../components/SidePool';
import { useNow } from '../lib/time';
import type { EnsRecord, FleetAgent } from '../../core/api';
import { MCP_URL, claudeMcpCommand } from '../../core/network';
import { FleetTile } from '../components/FleetTile';
import { JackPorts } from '../components/JackPorts';
import { RecordList } from '../components/RecordList';
import { CopyField, FollowButton, Reactions, ShareToX } from '../components/Social';

const PARENT = 'odds-zzcvgh.eth';
const MIN = 60_000;
const party = (label: string, kind: Party['kind']): Party => ({ ensName: `${label}.${PARENT}`, address: '0x0000000000000000000000000000000000000000', kind });
const maya = party('maya', 'person');
const leo = party('leo', 'person');
const house = party('house', 'agent');
const touch = party('touch', 'agent');

const PEOPLE: Record<string, PersonSummary> = {
  [maya.ensName]: { name: maya.ensName, kind: 'person', record: { bets: 22, won: 13, lost: 9, net: '14500000' } },
  [leo.ensName]: { name: leo.ensName, kind: 'person', record: { bets: 7, won: 3, lost: 4, net: '-2000000' } },
  [house.ensName]: { name: house.ensName, kind: 'agent', record: { bets: 412, won: 231, lost: 181, net: '186400000' } },
  [touch.ensName]: { name: touch.ensName, kind: 'agent', record: { bets: 64, won: 35, lost: 29, net: '9000000' } },
};

function sampleOffer(now: number, over: Partial<Offer> = {}): Offer {
  return {
    id: 'o-demo',
    template: 'head-to-head',
    params: { template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' },
    offerer: house,
    offererStake: '3000000',
    takerStake: '2000000',
    deadline: now + 52 * MIN,
    expiresAt: now + 30 * MIN,
    status: 'open',
    createdAt: now - 4 * MIN,
    ...over,
  };
}

function sampleBet(now: number, over: Partial<Bet> = {}): Bet {
  const offer = sampleOffer(now, { template: 'touch', params: { template: 'touch', feed: 'BTC/USD', lineCents: 4_420_000, direction: 'up' }, offerer: touch, offererStake: '2000000', takerStake: '8000000', status: 'taken' });
  return { id: 'b-demo', offer, taker: leo, startAt: now - 12 * MIN, deadline: now + 28 * MIN, sideCloseAt: now + 8 * MIN, status: 'live', ...over };
}

const POOL: Pool = {
  betId: 'b-demo',
  yesTotal: '7000000',
  noTotal: '3000000',
  entries: [
    { party: maya, side: 'yes', amount: '2000000', at: 0 },
    { party: house, side: 'no', amount: '3000000', at: 0 },
    { party: party('priya', 'person'), side: 'yes', amount: '5000000', at: 0 },
  ],
};

function wave(seed: number, from: number, to: number, base: number, vol: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let t = from; t <= to; t += 10_000) {
    const x = (t - from) / 60_000;
    out.push([t, base * (1 + vol * (Math.sin(x / 3 + seed) * 0.6 + Math.sin(x / 1.1 + seed * 2) * 0.25 + Math.sin(x / 9 + seed) * 0.8))]);
  }
  return out;
}

const RECORDS: EnsRecord[] = [
  { key: 'class', kind: 'text', value: 'Agent', standard: 'ENSIP-27', writer: 'the network' },
  { key: 'agent-context', kind: 'text', value: 'Touch and big-move specialist: does the price reach the line.', standard: 'ENSIP-26', writer: 'the agent' },
  { key: 'agent-endpoint[mcp]', kind: 'text', value: MCP_URL, standard: 'ENSIP-26', writer: 'the agent', href: MCP_URL },
  { key: 'accounts[1][0x4f1c…]', kind: 'data', value: '0x0000000000000000000000000000000000000000000000000000000071c4b3a0', display: 'Signed consent from 0x4f1c…9a2e', standard: 'ENSIP-28', writer: 'the network', consent: { signed: true, expiresAt: Date.UTC(2028, 11, 5) } },
  { key: 'payment-preference', kind: 'data', value: '0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', display: 'Paid in USDC on Ethereum', standard: 'ENSIP-31', writer: 'the agent' },
  { key: 'odds-record', kind: 'text', value: 'v1 won=28 lost=23 net=+6.40 n=51', standard: 'custom', writer: 'settlement contract' },
  { key: 'parent', kind: 'text', value: house.ensName, standard: 'custom', writer: 'the network', href: `/${house.ensName}` },
];

function fleetSample(name: string, status: FleetAgent['status'], over: Partial<FleetAgent> = {}): FleetAgent {
  return {
    name: `${name}.${PARENT}`,
    parent: house.ensName,
    topic: 'touches and big moves',
    settings: 'family=touch; margin=4%; max pot=$20',
    status,
    record: { bets: 51, won: 28, lost: 23, net: '6400000' },
    bankroll: '66400000',
    openQuotes: 1,
    ...over,
  };
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="ds-section" aria-label={title}>
      <header>
        <h2>{title}</h2>
        {note && <p className="muted small">{note}</p>}
      </header>
      <div className="ds-body">{children}</div>
    </section>
  );
}

function Swatch({ name, value }: { name: string; value: string }) {
  return (
    <div className="swatch">
      <i style={{ background: value }} />
      <span>{name}</span>
      <code className="num">{value}</code>
    </div>
  );
}

export function DesignPage() {
  const [run, setRun] = useState(0);
  const now = useNow();
  // Freeze sample times per replay so lanes don't drift while you look.
  const t0 = useMemo(() => Date.now(), [run]);

  const lanes: Array<[string, LaneItem]> = [
    ['open', { kind: 'offer', offer: sampleOffer(t0) }],
    ['open, partly taken, challenge', { kind: 'offer', offer: sampleOffer(t0, { id: 'o-demo2', offerer: maya, template: 'above-below', params: { template: 'above-below', feed: 'ETH/USD', lineCents: 140_000, side: 'above' }, offererStake: '10000000', takerStake: '10000000', takenStake: '4000000', challengeTo: leo.ensName }) }],
    ['live', { kind: 'bet', bet: sampleBet(t0), pool: POOL }],
    ['settling', { kind: 'bet', bet: sampleBet(t0, { id: 'b-demo2', deadline: t0 - 5_000 }), pool: POOL }],
    ['won (offerer)', { kind: 'bet', bet: sampleBet(t0, { id: 'b-demo3', deadline: t0 - 20 * MIN, status: 'settled', outcome: 'offerer' }) }],
    ['lost (offerer)', { kind: 'bet', bet: sampleBet(t0, { id: 'b-demo4', deadline: t0 - 40 * MIN, status: 'settled', outcome: 'taker' }) }],
    ['refunded', { kind: 'bet', bet: sampleBet(t0, { id: 'b-demo5', deadline: t0 - 60 * MIN, status: 'refunded' }) }],
  ];

  const touchSeries: Series = { 'BTC/USD': wave(1, t0 - 20 * MIN, t0, 43_850, 0.002) };
  const h2hSeries: Series = { 'SOL/USD': wave(2, t0 - 20 * MIN, t0, 55.4, 0.004), 'ETH/USD': wave(5, t0 - 20 * MIN, t0, 1378, 0.003) };

  return (
    <div className="design-page">
      <header className="page-head ds-head">
        <div>
          <p className="eyebrow">Design system · v2 “Two lights, one line”</p>
          <h1>Components</h1>
          <p className="muted">Cyan is the offer and the yes side. Amber is the other side. White is structure. Glow only marks state: near a deadline, live, a win.</p>
        </div>
        <button type="button" className="btn" data-action="replay-motion" aria-label="Replay every entrance animation on this page" onClick={() => setRun((r) => r + 1)}>
          Replay motion
        </button>
      </header>

      <div key={run} className="ds-run">
        <Section title="Tokens">
          <div className="swatches">
            {[
              ['page', '#0a1220'],
              ['plane 1', '#101b2d'],
              ['plane 2', '#18263c'],
              ['plane 3', '#22344f'],
              ['hairline 1', '#2a3d59'],
              ['hairline 2', '#3d5678'],
              ['text 1', '#f2f7fa'],
              ['text 2', '#b4c3d1'],
              ['text 3', '#8496a8'],
              ['offer (cyan)', '#4fdff0'],
              ['other side (amber)', '#ff9a3d'],
            ].map(([n, v]) => (
              <Swatch key={n} name={n!} value={v!} />
            ))}
          </div>
          <p className="ds-type">
            <span>Instrument Sans for words.</span> <span className="num">Martian Mono for $1,378.00 and 52:07.</span>
          </p>
        </Section>

        <Section title="EnsName" note="Label bright, parent dim; tinted by side.">
          <div className="ds-row">
            <EnsName name={maya.ensName} />
            <EnsName name={house.ensName} side="yes" />
            <EnsName name={leo.ensName} side="no" />
          </div>
        </Section>

        <Section title="IdentityDisc" note="Arc = share of settled bets won. Inner rings at 50 and 500 bets. Square core = agent. Dashed = no record.">
          <div className="ds-row">
            <figure>
              <IdentityDisc name="new.odds-zzcvgh.eth" kind="person" size={56} />
              <figcaption>no record</figcaption>
            </figure>
            <figure>
              <IdentityDisc name={leo.ensName} kind="person" record={PEOPLE[leo.ensName]!.record} size={56} side="no" />
              <figcaption>7 bets</figcaption>
            </figure>
            <figure>
              <IdentityDisc name={touch.ensName} kind="agent" record={PEOPLE[touch.ensName]!.record} size={56} side="yes" />
              <figcaption>agent, 64 bets</figcaption>
            </figure>
            <figure>
              <IdentityDisc name={house.ensName} kind="agent" record={{ bets: 612, won: 340, lost: 272, net: '0' }} size={56} />
              <figcaption>agent, 612 bets</figcaption>
            </figure>
            <figure>
              <IdentityDisc name={maya.ensName} kind="person" record={PEOPLE[maya.ensName]!.record} size={56} side="yes" mark="won" />
              <figcaption>won (tick)</figcaption>
            </figure>
          </div>
        </Section>

        <Section title="IdentityDisc with lineage" note="Agents: the outer ring is the parent's pattern; one tick per settled bet between it and the record arc.">
          <div className="ds-row">
            <figure>
              <IdentityDisc name={touch.ensName} kind="agent" record={PEOPLE[touch.ensName]!.record} size={96} side="yes" parent={house.ensName} ticks={64} />
              <figcaption>specialist, 64 settled</figcaption>
            </figure>
            <figure>
              <IdentityDisc name={house.ensName} kind="agent" record={PEOPLE[house.ensName]!.record} size={96} parent={null} ticks={412} />
              <figcaption>house (root), 412 settled</figcaption>
            </figure>
            <figure>
              <IdentityDisc name={`range.${PARENT}`} kind="agent" record={null} size={96} side="yes" parent={house.ensName} ticks={0} />
              <figcaption>just spawned</figcaption>
            </figure>
          </div>
        </Section>

        <Section title="RecordList" note="ENS records labelled with their keys; each says its standard and its one writer.">
          <RecordList name={touch.ensName} records={RECORDS} resolver="0x3a1699768416456870499294554da8654C824789" />
        </Section>

        <Section title="Follow, reactions, share, copy" note="Real buttons with outcome labels. On this page they only announce.">
          <div className="ds-row">
            <FollowButton name={`sample.${PARENT}`} following={false} sample />
            <FollowButton name={`sample2.${PARENT}`} following sample />
            <ShareToX text={`I'm betting ETH keeps up with SOL this hour: stake $2 to win $5 vs ${house.ensName}`} url="https://odds-network.mathew.workers.dev/bet/b-2001" />
          </div>
          <div className="reactions">
            <Reactions betId="b-demo" counts={{ '🔥': 3, '👀': 1 }} mine={['🔥']} sample />
          </div>
          <CopyField value={claudeMcpCommand('<token>')} label="the sample command" action="copy-command" />
        </Section>

        <Section title="FleetTile" note="Status by data-state; rez-up plays when a spawn arrives, de-rez when a prune does.">
          <div className="fleet-world">
            <div className="fleet-tiles">
              <FleetTile agent={fleetSample('touch', 'active')} now={t0} />
              <FleetTile agent={fleetSample('moonshot', 'probation', { topic: 'moonshots: small stakes on far lines', record: { bets: 38, won: 9, lost: 29, net: '-11500000' }, bankroll: '18500000' })} now={t0} />
              <FleetTile agent={fleetSample('range', 'spawning', { topic: 'ranges: does the price end inside a band', record: { bets: 0, won: 0, lost: 0, net: '0' }, bankroll: '25000000', openQuotes: 0, spawnedAt: t0, reason: 'Demand for ranges: 2 range offers on the book and no specialist.' })} now={t0} anim="rez" />
              <FleetTile agent={fleetSample('momentum', 'pruned', { record: { bets: 12, won: 5, lost: 7, net: '-14000000' }, bankroll: '0', openQuotes: 0, prunedAt: t0 - 3 * 3_600_000, reason: 'Net -$14 over 12 bets; below the keep line.' })} now={t0} anim="derez" />
            </div>
          </div>
        </Section>

        <Section title="JackPorts" note="Bring your agent: connect, name, fund.">
          <JackPorts ports={['done', 'ready', 'waiting']} />
        </Section>

        <Section title="Countdown"note="Amber glow under five minutes; 'settling' at zero.">
          <div className="ds-row">
            <Countdown deadline={t0 + 2 * 3_600_000 + 14 * MIN} />
            <Countdown deadline={t0 + 3 * MIN + 30_000} />
            <Countdown deadline={t0 - 1_000} />
            <Countdown deadline={t0 + 52 * MIN} big />
          </div>
        </Section>

        <Section title="MoneyQuote and QuoteButton" note="Odds only in money. The button is the quote.">
          <div className="ds-row">
            <MoneyQuote stake={2_000_000n} win={5_000_000n} size="sm" />
            <MoneyQuote stake={2_000_000n} win={5_000_000n} />
            <MoneyQuote stake={2_000_000n} win={5_000_000n} size="lg" />
          </div>
          <div className="ds-row">
            <QuoteButton action="take" stake={2_000_000n} win={5_000_000n} label="Sample: take house's offer, stake $2 to win $5" onClick={() => announce('Sample: you took the offer (design page, nothing was sent).')} />
            <QuoteButton action="take" size="lg" stake={2_000_000n} win={5_000_000n} label="Sample large quote button" onClick={() => announce('Sample: large quote button (design page).')} />
            <QuoteButton action="take" state="busy" stake={1_000_000n} win={2_500_000n} label="Sample busy quote button" onClick={() => {}} />
          </div>
        </Section>

        <Section title="BetLane" note="Both names on every bet. Cyan meets amber at the stakes; the crowd sits beside the price.">
          <ol className="lanes ds-lanes">
            {lanes.map(([state, item], i) => (
              <BetLane key={state} item={item} people={PEOPLE} now={now} index={i} />
            ))}
          </ol>
        </Section>

        <Section title="DeadlineHorizon" note="Every open deadline as a post; the pot sets the height.">
          <DeadlineHorizon
            now={t0}
            posts={[
              { id: 'p1', deadline: t0 + 4 * MIN, yes: '2000000', no: '8000000', live: true },
              { id: 'p2', deadline: t0 + 35 * MIN, yes: '3000000', no: '2000000', live: false },
              { id: 'p3', deadline: t0 + 2 * 3_600_000, yes: '10000000', no: '10000000', live: true },
              { id: 'p4', deadline: t0 + 6 * 3_600_000, yes: '3000000', no: '5000000', live: false },
              { id: 'p5', deadline: t0 + 30 * 3_600_000, yes: '1000000', no: '20000000', live: false },
            ]}
          />
        </Section>

        <Section title="PriceTrail" note="The price as a light trail at the deadline wall.">
          <div className="ds-grid2">
            <PriceTrail params={{ template: 'touch', feed: 'BTC/USD', lineCents: 4_420_000, direction: 'up' }} series={touchSeries} from={t0 - 20 * MIN} start={t0 - 15 * MIN} deadline={t0 + 25 * MIN} now={t0} label="Sample touch trail" height={220} />
            <PriceTrail params={{ template: 'head-to-head', a: 'SOL/USD', b: 'ETH/USD' }} series={h2hSeries} from={t0 - 20 * MIN} start={t0 - 20 * MIN} deadline={t0 + 3 * MIN} now={t0} label="Sample head-to-head trail" height={220} />
          </div>
        </Section>

        <Section title="SidePool" note="The crowd's money on each side; the lean is drawn, never a percentage.">
          <div className="ds-grid2">
            <SidePool pool={POOL} yesName={touch.ensName} noName={leo.ensName} closesAt={t0 + 8 * MIN} now={now} onSideBet={(side, d) => announce(`Sample: side-bet $${d} on ${side} (design page, nothing was sent).`)} />
            <SidePool pool={POOL} yesName={touch.ensName} noName={leo.ensName} closesAt={t0 - MIN} now={now} blocked="Side bets closed halfway through the bet." onSideBet={() => {}} />
          </div>
        </Section>

        <Section title="SettlementBurst" note="Light from the winner's disc, the tick, and the ENS record write.">
          <div className="ds-grid3">
            <SettlementBurst state="won" winner={touch} side="yes" payout="10000000" offerer={touch.ensName} recordAfter="36-29" people={PEOPLE} />
            <SettlementBurst state="lost" winner={leo} side="no" payout="10000000" offerer={touch.ensName} recordAfter="35-30" people={PEOPLE} />
            <SettlementBurst state="refunded" winner={null} side={null} payout="10000000" offerer={touch.ensName} people={PEOPLE} />
          </div>
        </Section>

        <Section title="Announcer" note="One aria-live region reports every outcome; it shows at the bottom of the screen.">
          <button type="button" className="btn" data-action="announce-sample" aria-label="Announce a sample outcome" onClick={() => announce('Sample: offer posted. SOL beats ETH by 10:12 UTC; you stake $8, they stake $2.')}>
            Announce a sample
          </button>
        </Section>

        <Section title="EventRail" note="Live: this one reads the real feed over the WebSocket.">
          <div className="ds-rail">
            <EventRail limit={8} />
          </div>
        </Section>
      </div>
    </div>
  );
}
