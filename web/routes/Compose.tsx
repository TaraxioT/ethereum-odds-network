// Post odds (the Post tab, D59). Everything is picked, nothing is typed: the
// kind of bet, the asset, the line and the deadline as chips and steppers, the
// stakes as "you stake / they stake" in money, how long it stays open, and
// whether it is open to anyone or a challenge to one name. At the bottom, the
// odds card exactly as takers will see it, and one filled POST button.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { BoardResponse, FeedInfo, PostOfferRequest, TakeResponse } from '../../core/api';
import { describeOtherSide, describeQuestion, formatDeadline, formatPrice, TEMPLATES } from '../../core/describe';
import { nameText } from '../lib/names';
import { formatUsd, paidOut, usd } from '../../core/money';
import type { Offer, OfferParams, TemplateId } from '../../core/types';
import { announce } from '../components/Announcer';
import { Card, CardAct, CardQ, CardWho, Facts, type FactCell } from '../components/Card';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { PriceTrail } from '../components/PriceTrail';
import { TxButton, useTxProgress } from '../components/TxButton';
import { ApiError, useLive } from '../lib/api';
import { usdUnits } from '../lib/bets';
import { circuitColor, rememberKinds } from '../lib/circuit';
import { usePrices } from '../lib/prices';
import { signInHref, useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';
import { useActions } from '../live/actions';
import { swapWords } from '../live/pay';
import { marketOpenAt, nextMarketOpen } from '../../core/prices';
import { presetFromJob, presetFromSearch, type Preset } from '../lib/challenge';

const MINUTE = 60_000;
const DEADLINES = [2, 5, 15, 30, 60, 120, 360, 1440];
const EXPIRIES = [1, 2, 10, 30, 60, 360];
const STAKE_CHIPS = [1, 2, 5, 10, 20];
const MOVE_CHIPS = [100, 150, 200, 300, 500];
const MOON_CHIPS = [500, 1000, 2000, 5000];
const LINE_TEMPLATES: TemplateId[] = ['touch', 'above-below', 'range'];
/**
 * D76: a fixed-line question (above/below or a range, at a time) needs only the price at its deadline,
 * so it may be posted while its market is closed when the deadline falls in open hours.
 * Touch and head-to-head read the whole window and still need the market open.
 */
const FIXED_LINE: TemplateId[] = ['above-below', 'range'];
const isFixedLine = (t: TemplateId) => FIXED_LINE.includes(t);

function stepFor(price: number): number {
  if (price >= 10_000) return 50;
  if (price >= 1_000) return 5;
  if (price >= 100) return 1;
  if (price >= 10) return 0.1;
  return 0.01;
}

function minutesLabel(m: number): string {
  if (m < 60) return `${m} min`;
  if (m < 1440) return `${m / 60} h`;
  return `${m / 1440} day`;
}

function nyTime(ms: number): string {
  return new Date(ms).toLocaleString('en-US', { weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/New_York' });
}

function Stepper({ label, value, onDown, onUp, downLabel, upLabel, action, disabledDown, disabledUp }: { label: string; value: string; onDown: () => void; onUp: () => void; downLabel: string; upLabel: string; action: string; disabledDown?: boolean; disabledUp?: boolean }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" data-action={`${action}-down`} aria-label={downLabel} onClick={onDown} disabled={disabledDown}>
        −
      </button>
      <output className="num" aria-live="off">
        {value}
      </output>
      <button type="button" data-action={`${action}-up`} aria-label={upLabel} onClick={onUp} disabled={disabledUp}>
        +
      </button>
    </div>
  );
}

/** One numbered section of the composer: a Michroma head, then its pickers. */
function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <fieldset className="step">
      <legend className="section-head">
        <span className="step-n num">{n}</span> {title}
      </legend>
      {children}
    </fieldset>
  );
}

function AssetChips({ feeds, value, onPick, template, exclude, label, action }: { feeds: FeedInfo[]; value: string; onPick: (s: string) => void; template: TemplateId; exclude?: string; label: string; action: string }) {
  const crypto = feeds.filter((f) => f.assetClass === 'crypto');
  const rwa = feeds.filter((f) => f.assetClass !== 'crypto');
  const chip = (f: FeedInfo) => {
    const lineOnly = LINE_TEMPLATES.includes(template) && f.relativeOnly;
    const closedOk = !f.marketOpen && isFixedLine(template);
    const disabled = (!f.marketOpen && !closedOk) || lineOnly || f.symbol === exclude;
    const opens = `opens ${f.nextOpen ? nyTime(f.nextOpen) : 'later'} New York time`;
    const why = closedOk ? `market closed, ${opens}; settles at a deadline after it opens` : !f.marketOpen ? `market closed, ${opens}` : lineOnly ? 'priced under $1: use head-to-head, big move or moonshot' : '';
    return (
      <button
        key={f.symbol}
        type="button"
        className="asset"
        aria-pressed={value === f.symbol}
        disabled={disabled}
        data-action={action}
        data-asset={f.symbol}
        data-market={f.marketOpen ? 'open' : 'closed'}
        aria-label={`${label}: ${f.label} at ${formatPrice(f.symbol, f.price)}${why ? ` (${why})` : ''}`}
        title={why || undefined}
        onClick={() => onPick(f.symbol)}
      >
        <span>{f.label}</span>
        <small className="num">{f.marketOpen ? formatPrice(f.symbol, f.price) : 'closed'}</small>
      </button>
    );
  };
  // All shut and nothing can use them: one line instead of a row of dead chips (D76 keeps them for fixed-line).
  const closedAll = rwa.length > 0 && rwa.every((f) => !f.marketOpen) && !isFixedLine(template);
  return (
    <div className="assets">
      <div className="chips" role="group" aria-label={`${label}: crypto`}>
        {crypto.map(chip)}
      </div>
      {rwa.length > 0 &&
        (closedAll ? (
          <p className="compose-note" data-state="market-closed">
            Real-world assets ({rwa.map((f) => f.label).join(', ')}) are closed now
            {rwa[0]!.nextOpen && <>; equities open {nyTime(rwa.find((f) => f.assetClass === 'us-equity')?.nextOpen ?? rwa[0]!.nextOpen)} New York time</>}. Above or below and range questions can still use them, with a deadline after the open.
          </p>
        ) : (
          <>
            <p className="compose-note">Real-world assets{rwa.some((f) => !f.marketOpen) && isFixedLine(template) ? ': closed ones settle at a deadline after they open' : ''}</p>
            <div className="chips" role="group" aria-label={`${label}: real-world assets`}>
              {rwa.map(chip)}
            </div>
          </>
        ))}
    </div>
  );
}

export function ComposePage() {
  const board = useLive<BoardResponse>('/api/offers', 30_000);
  const { me, loading } = useSession();
  const actions = useActions();
  const navigate = useNavigate();
  const now = useNow();

  // A challenge (or a title) can open the composer on its own question: ?template=&feed=&a=&b=.
  const [search] = useSearchParams();
  const [preset] = useState<Preset | null>(() => presetFromSearch(search));
  const [template, setTemplate] = useState<TemplateId>(preset?.template ?? 'head-to-head');
  const [a, setA] = useState(preset?.a ?? 'SOL/USD');
  const [b, setB] = useState(preset?.b && preset.b !== (preset?.a ?? 'SOL/USD') ? preset.b : preset?.a === 'ETH/USD' ? 'BTC/USD' : 'ETH/USD');
  const [feed, setFeed] = useState(preset?.feed ?? 'ETH/USD');
  const [k, setK] = useState(2); // line offset in steps from the current price
  const [k2, setK2] = useState(2); // range half-width in steps
  const [direction, setDirection] = useState<'above' | 'below'>('above');
  const [moveBps, setMoveBps] = useState(200);
  const [moonBps, setMoonBps] = useState(1000);
  const [deadlineMin, setDeadlineMin] = useState(60);
  const [expiryMin, setExpiryMin] = useState(10);
  const [you, setYou] = useState(8);
  const [they, setThey] = useState(2);
  // A profile's Challenge button opens the composer with ?challengeTo=<name>.
  const [challenge, setChallenge] = useState<string | null>(() => search.get('challengeTo'));
  const tx = useTxProgress();

  useEffect(() => {
    if (board.state !== 'ready') return;
    syncClock(board.value.now);
    rememberKinds(board.value.people);
  }, [board]);

  // Challenging a house agent with no question in the link: ask about its own job (ETH closes -> above/below on ETH).
  const [jobApplied, setJobApplied] = useState(false);
  useEffect(() => {
    if (jobApplied || preset || !challenge || board.state !== 'ready') return;
    setJobApplied(true);
    const p = presetFromJob(board.value.people[challenge]?.house?.job);
    if (!p) return;
    setTemplate(p.template);
    if (p.feed) setFeed(p.feed);
    if (p.a) setA(p.a);
    if (p.b && p.b !== p.a) setB(p.b);
  }, [board, challenge, preset, jobApplied]);

  const feeds = board.state === 'ready' ? board.value.feeds : [];
  const people = board.state === 'ready' ? board.value.people : {};
  const info = (s: string) => feeds.find((f) => f.symbol === s);
  const current = info(feed)?.price ?? 0;
  const step = stepFor(current);
  const base = Math.round(current / step) * step;
  const toCents = (v: number) => Math.round(v * 100);

  // Keep a line feed valid for line templates, and a closed market only for fixed-line ones (D76).
  useEffect(() => {
    if (LINE_TEMPLATES.includes(template) && info(feed)?.relativeOnly) setFeed('ETH/USD');
    else if (!isFixedLine(template) && info(feed) && !info(feed)!.marketOpen) setFeed('ETH/USD');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template, feeds.length]);

  const params: OfferParams | null = useMemo(() => {
    if (!current && template !== 'head-to-head') return null;
    switch (template) {
      case 'head-to-head':
        return { template, a, b };
      case 'touch': {
        const kk = k === 0 ? 1 : k;
        return { template, feed, lineCents: toCents(base + kk * step), direction: kk > 0 ? 'up' : 'down' };
      }
      case 'big-move':
        return { template, feed, moveBps };
      case 'above-below':
        return { template, feed, lineCents: toCents(base + k * step), side: direction };
      case 'range':
        return { template, feed, lowCents: toCents(base - k2 * step), highCents: toCents(base + k2 * step) };
      case 'moonshot':
        return { template, feed, lineCents: 0, moveBps: moonBps };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template, a, b, feed, k, k2, direction, moveBps, moonBps, base, step, current]);

  const deadline = Math.ceil((now + deadlineMin * MINUTE) / MINUTE) * MINUTE;
  const expiry = Math.min(now + expiryMin * MINUTE, deadline);
  const symbols = params ? (params.template === 'head-to-head' ? [params.a, params.b] : [params.feed]) : [];
  // Fixed-line: only the deadline must fall in open hours (D76); otherwise the market must be open now.
  const closed = symbols.map(info).find((f) => f && (isFixedLine(template) ? !marketOpenAt(f.symbol, deadline) : !f.marketOpen));
  const [chartFrom] = useState(() => Date.now() - 60 * MINUTE);
  const series = usePrices(symbols, chartFrom, null, 5_000);
  const question = params ? describeQuestion(params, deadline, now) : '';
  const pot = usd(you + they);
  // What settlement pays the winner: the pot less the 1% network fee (D70).
  const wins = paidOut(pot);
  const others = Object.values(people).filter((p) => p.name !== me?.user?.ensName);
  const tpl = TEMPLATES.find((t) => t.id === template);
  const n = template === 'head-to-head' ? 0 : 1;

  async function post() {
    if (!params) return;
    if (!me?.user) {
      announce('Sign in to post an offer.', 'info');
      navigate(signInHref());
      return;
    }
    const req: PostOfferRequest = {
      params,
      offererStake: usdUnits(you),
      takerStake: usdUnits(they),
      deadline,
      expiresAt: expiry,
      ...(challenge ? { challengeTo: challenge } : {}),
    };
    try {
      const r = await actions.post<{ offer: Offer; swap?: TakeResponse['swap'] }>('/api/offers', req, tx.onProgress, 'Post the offer');
      announce(`${swapWords(r.swap)}Offer posted: ${question}. You stake ${formatUsd(usd(you))}, they stake ${formatUsd(usd(they))}; the winner gets ${formatUsd(wins)}.${challenge ? ` Challenge sent to ${challenge}.` : ''}`);
      navigate(`/offer/${r.offer.id}`);
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, 'Post the offer');
      announce(`Not posted: ${why}`, 'error');
    }
  }

  const lineText = (cents: number) => formatPrice(feed, cents / 100);
  const meName = me?.user?.ensName ?? null;
  const meKind = me?.user?.kind ?? 'person';
  const previewFacts: FactCell[] = [
    { label: 'They stake', value: formatUsd(usd(they)), id: 'stake' },
    { label: 'They win', value: formatUsd(wins), id: 'win' },
    { label: 'Settles in', value: minutesLabel(deadlineMin), tone: 'plain', id: 'settles' },
    { label: 'Pot', value: formatUsd(pot), id: 'pot' },
  ];

  return (
    <article className="compose-page" data-state={board.state === 'ready' ? 'ready' : board.state}>
      <header className="page-head">
        <h1 className="page-title">Post odds</h1>
        <p className="page-lede">Pick everything; nothing to type. The card at the bottom is what takers will see.</p>
      </header>

      {!loading && !me?.user && (
        <p className="compose-gate">
          You can build odds now;{' '}
          <Link to={signInHref()} data-action="open-sign-in" aria-label="Sign in to post offers">
            sign in
          </Link>{' '}
          to post them.
        </p>
      )}

      {challenge && (
        <p className="challenge-banner" data-state="challenge">
          <span>
            Challenging <EnsName name={challenge} />. Only they can take this.
          </span>
          <button type="button" className="link-button" data-action="clear-challenge" aria-label="Open this offer to anyone instead" onClick={() => setChallenge(null)}>
            Open it to anyone
          </button>
        </p>
      )}

      {board.state === 'error' && (
        <p className="compose-gate" data-state="error">
          Prices didn't load: {board.message}.{' '}
          <button type="button" className="link-button" data-action="retry" aria-label="Load prices again" onClick={board.reload}>
            Try again
          </button>
        </p>
      )}

      <Step n={1} title="Kind of bet">
        <div className="chips" role="radiogroup" aria-label="Template">
          {TEMPLATES.map((t) => (
            <button key={t.id} type="button" role="radio" aria-checked={template === t.id} data-action="pick-template" data-template={t.id} aria-label={`Template: ${t.name}. ${t.blurb}`} onClick={() => setTemplate(t.id)}>
              {t.name}
            </button>
          ))}
        </div>
        {tpl && (
          <p className="compose-note">
            {tpl.blurb} <span className="muted">{tpl.example}</span>
          </p>
        )}
      </Step>

      <Step n={2} title={template === 'head-to-head' ? 'Which asset beats which' : 'Asset'}>
        {template === 'head-to-head' ? (
          <>
            <p className="compose-label">Your pick</p>
            <AssetChips feeds={feeds} value={a} onPick={setA} template={template} exclude={b} label="Your pick" action="pick-asset-a" />
            <p className="compose-label">Beats</p>
            <AssetChips feeds={feeds} value={b} onPick={setB} template={template} exclude={a} label="Beats" action="pick-asset-b" />
          </>
        ) : (
          <AssetChips
            feeds={feeds}
            value={feed}
            onPick={(s) => {
              setFeed(s);
              setK(template === 'touch' ? 2 : k);
              // A closed market (fixed-line only): default the deadline to an hour into its next session.
              const f = info(s);
              if (f && !f.marketOpen && !marketOpenAt(s, deadline)) {
                const opens = f.nextOpen ?? nextMarketOpen(s, Date.now());
                if (opens) setDeadlineMin(Math.ceil((opens - Date.now()) / MINUTE / 15) * 15 + 60);
              }
            }}
            template={template}
            label="Asset"
            action="pick-asset"
          />
        )}
        {feeds.length === 0 && board.state === 'loading' && <p className="compose-note">Loading prices…</p>}
      </Step>

      {template !== 'head-to-head' && (
        <Step n={3} title="The line">
          {info(feed) && (
            <p className="compose-note">
              {info(feed)!.label} is at <b className="num money">{formatPrice(feed, current)}</b> now.
            </p>
          )}
          {(template === 'touch' || template === 'above-below') && params && 'lineCents' in params && (
            <>
              {template === 'above-below' && (
                <div className="chips" role="group" aria-label="Side of the line">
                  <button type="button" aria-pressed={direction === 'above'} data-action="pick-side" data-side="above" aria-label="At or above the line" onClick={() => setDirection('above')}>
                    At or above
                  </button>
                  <button type="button" aria-pressed={direction === 'below'} data-action="pick-side" data-side="below" aria-label="Below the line" onClick={() => setDirection('below')}>
                    Below
                  </button>
                </div>
              )}
              <div className="chips" role="group" aria-label="Line presets">
                {[-6, -3, -1, 1, 3, 6].map((m) => {
                  const v = toCents(base + m * step * (current >= 1000 ? 2 : 1));
                  return (
                    <button key={m} type="button" aria-pressed={toCents(base + k * step) === v} data-action="pick-line" aria-label={`Line at ${lineText(v)}`} onClick={() => setK(Math.round((v / 100 - base) / step))}>
                      <span className="num">{lineText(v)}</span>
                    </button>
                  );
                })}
              </div>
              <Stepper
                label="Line"
                action="line"
                value={lineText(params.lineCents)}
                onDown={() => setK((x) => (template === 'touch' && x - 1 === 0 ? -1 : x - 1))}
                onUp={() => setK((x) => (template === 'touch' && x + 1 === 0 ? 1 : x + 1))}
                downLabel={`Lower the line to ${lineText(toCents(base + (k - 1 === 0 && template === 'touch' ? -1 : k - 1) * step))}`}
                upLabel={`Raise the line to ${lineText(toCents(base + (k + 1 === 0 && template === 'touch' ? 1 : k + 1) * step))}`}
              />
            </>
          )}
          {template === 'range' && params?.template === 'range' && (
            <>
              <div className="chips" role="group" aria-label="Range width">
                {[1, 2, 4, 8].map((m) => (
                  <button key={m} type="button" aria-pressed={k2 === m} data-action="pick-range" aria-label={`Range ${lineText(toCents(base - m * step))} to ${lineText(toCents(base + m * step))}`} onClick={() => setK2(m)}>
                    <span className="num">±{formatPrice(feed, m * step)}</span>
                  </button>
                ))}
              </div>
              <Stepper
                label="Range"
                action="range"
                value={`${lineText(params.lowCents)} – ${lineText(params.highCents)}`}
                onDown={() => setK2((x) => Math.max(1, x - 1))}
                onUp={() => setK2((x) => x + 1)}
                disabledDown={k2 <= 1}
                downLabel="Narrow the range"
                upLabel="Widen the range"
              />
            </>
          )}
          {template === 'big-move' && (
            <>
              <div className="chips" role="group" aria-label="Move size">
                {MOVE_CHIPS.map((m) => (
                  <button key={m} type="button" aria-pressed={moveBps === m} data-action="pick-move" aria-label={`Moves ${m / 100}% either way`} onClick={() => setMoveBps(m)}>
                    <span className="num">{m / 100}%</span>
                  </button>
                ))}
              </div>
              <Stepper label="Move size" action="move" value={`${moveBps / 100}%`} onDown={() => setMoveBps((x) => Math.max(25, x - 25))} onUp={() => setMoveBps((x) => Math.min(5000, x + 25))} downLabel="Smaller move" upLabel="Bigger move" />
            </>
          )}
          {template === 'moonshot' && (
            <>
              <div className="chips" role="group" aria-label="How far up">
                {MOON_CHIPS.map((m) => (
                  <button key={m} type="button" aria-pressed={moonBps === m} data-action="pick-move" aria-label={`Up ${m / 100}% by the deadline`} onClick={() => setMoonBps(m)}>
                    <span className="num">+{m / 100}%</span>
                  </button>
                ))}
              </div>
              <Stepper label="How far up" action="move" value={`+${moonBps / 100}%`} onDown={() => setMoonBps((x) => Math.max(100, x - 100))} onUp={() => setMoonBps((x) => Math.min(10_000, x + 100))} downLabel="Nearer line" upLabel="Farther line" />
            </>
          )}
          {params && symbols.every((s) => series[s]) && (
            <div className="trail-wrap">
              <PriceTrail params={params} series={series} from={chartFrom} deadline={deadline} now={now} height={150} label={`Preview of ${question}: the last hour of prices and the deadline wall`} />
            </div>
          )}
        </Step>
      )}

      <Step n={3 + n} title="When it's decided">
        <div className="chips" role="group" aria-label="Deadline">
          {DEADLINES.map((m) => (
            <button key={m} type="button" aria-pressed={deadlineMin === m} data-action="pick-deadline" aria-label={`Deadline in ${minutesLabel(m)}`} onClick={() => { setDeadlineMin(m); setExpiryMin((e) => (e >= m ? Math.max(1, Math.floor(m / 2)) : e)); }}>
              <span className="num">{minutesLabel(m)}</span>
            </button>
          ))}
        </div>
        <Stepper
          label="Deadline"
          action="deadline"
          value={formatDeadline(deadline, now)}
          onDown={() => setDeadlineMin((x) => x > 15 ? Math.max(15, x - 15) : x)}
          onUp={() => setDeadlineMin((x) => Math.min(7 * 1440, x + 15))}
          disabledDown={deadlineMin <= 15}
          downLabel="Deadline 15 minutes earlier"
          upLabel="Deadline 15 minutes later"
        />
        {closed && (
          <p className="compose-warn" data-state="market-closed">
            {isFixedLine(template)
              ? <>{closed.label} market is closed at that deadline. Pick a deadline after it opens ({closed.nextOpen ? nyTime(closed.nextOpen) : 'later'} New York time).</>
              : <>{closed.label} market closed. Pick a crypto asset, or come back {closed.nextOpen ? nyTime(closed.nextOpen) : 'later'} New York time.</>}
          </p>
        )}
      </Step>

      <Step n={4 + n} title="The money">
        <p className="compose-label">You stake</p>
        <div className="chips" role="group" aria-label="You stake">
          {STAKE_CHIPS.map((d) => (
            <button key={d} type="button" aria-pressed={you === d} data-action="pick-your-stake" aria-label={`You stake $${d}`} onClick={() => setYou(d)}>
              <span className="num">${d}</span>
            </button>
          ))}
        </div>
        <Stepper label="You stake" action="your-stake" value={formatUsd(usd(you))} onDown={() => setYou((x) => Math.max(1, x - 1))} onUp={() => setYou((x) => Math.min(100, x + 1))} disabledDown={you <= 1} disabledUp={you >= 100} downLabel={`You stake $${Math.max(1, you - 1)}`} upLabel={`You stake $${Math.min(100, you + 1)}`} />
        <p className="compose-label">They stake</p>
        <div className="chips" role="group" aria-label="They stake">
          {STAKE_CHIPS.map((d) => (
            <button key={d} type="button" aria-pressed={they === d} data-action="pick-their-stake" aria-label={`They stake $${d}`} onClick={() => setThey(d)}>
              <span className="num">${d}</span>
            </button>
          ))}
        </div>
        <Stepper label="They stake" action="their-stake" value={formatUsd(usd(they))} onDown={() => setThey((x) => Math.max(1, x - 1))} onUp={() => setThey((x) => Math.min(100, x + 1))} disabledDown={they <= 1} disabledUp={they >= 100} downLabel={`They stake $${Math.max(1, they - 1)}`} upLabel={`They stake $${Math.min(100, they + 1)}`} />
        <p className="compose-note">
          The winner gets <b className="num money">{formatUsd(wins)}</b> (the pot less the 1% network fee).
        </p>
      </Step>

      <Step n={5 + n} title="Who can take it">
        <p className="compose-label">Stays open for</p>
        <div className="chips" role="group" aria-label="Offer expiry">
          {EXPIRIES.map((m) => (
            <button key={m} type="button" aria-pressed={expiryMin === m} data-action="pick-expiry" aria-label={`Offer open for ${minutesLabel(m)}`} disabled={m > deadlineMin} onClick={() => setExpiryMin(m)}>
              <span className="num">{minutesLabel(m)}</span>
            </button>
          ))}
        </div>
        <p className="compose-label">Open to</p>
        <div className="chips people" role="radiogroup" aria-label="Open to">
          <button type="button" role="radio" aria-checked={challenge === null} data-action="pick-open" aria-label="Open to anyone" onClick={() => setChallenge(null)}>
            Anyone
          </button>
          {others.map((p) => (
            <button key={p.name} type="button" role="radio" className="person" aria-checked={challenge === p.name} data-action="challenge-name" data-name={p.name} aria-label={`Challenge ${p.name}`} onClick={() => setChallenge(p.name)}>
              <IdentityDisc name={p.name} kind={p.kind} record={p.record} size={18} />
              <EnsName name={p.name} kind={p.kind} link={false} />
            </button>
          ))}
        </div>
      </Step>

      <section className="compose-preview" aria-label="Preview: the card takers will see">
        <h2 className="section-head">Preview</h2>
        <Card variant={challenge ? 'callout' : 'odds'} as="div" id="preview" light={meName ? circuitColor(meName, meKind) : null} state="preview">
          {meName ? (
            <CardWho name={meName} kind={meKind} record={people[meName]?.record ?? null} aside="just now" />
          ) : (
            <header className="card-who">
              <span className="preview-anon" aria-hidden="true" />
              <div className="card-id">
                <span className="ens">You</span>
                <span className="card-record">Sign in to post under your name</span>
              </div>
              <span className="card-aside">just now</span>
            </header>
          )}
          <CardQ>{question || 'Pick an asset to see the question'}</CardQ>
          <Facts cells={previewFacts} />
          <CardAct
            line={
              params ? (
                <>
                  {challenge ? <>Only {nameText(challenge)} can take it. </> : null}Taking it says <b>{describeOtherSide(params)}</b>. You stake <b className="num">{formatUsd(usd(you))}</b>; open for {minutesLabel(expiryMin)}.
                </>
              ) : (
                'Pick an asset to finish the odds.'
              )
            }
          />
        </Card>
        <TxButton
          progress={tx.progress}
          className="post-button"
          action="post-offer"
          block
          disabled={!params || Boolean(closed)}
          label={`Post offer: ${question}; you stake ${formatUsd(usd(you))}, they stake ${formatUsd(usd(they))}, ${challenge ? `a challenge to ${challenge}` : 'open to anyone'}`}
          onClick={post}
        >
          Post <b className="num">{formatUsd(usd(you))}</b>
        </TxButton>
        {closed && <p className="compose-warn">{isFixedLine(template) ? "Market closed at the deadline: this can't be posted yet." : "Market closed: this can't be posted now."}</p>}
      </section>
    </article>
  );
}
