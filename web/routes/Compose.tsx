// The offer composer. Everything is picked, nothing is typed: template, asset,
// level and time as chips and steppers, stakes as "you stake / they stake" in
// money, expiry, and open to anyone or a challenge to one name.

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import type { BoardResponse, FeedInfo, PostOfferRequest, TakeResponse } from '../../core/api';
import { describeClaim, describeOtherSide, describeQuestion, formatDeadline, formatPrice, TEMPLATES } from '../../core/describe';
import { formatUsd, usd } from '../../core/money';
import type { Offer, OfferParams, TemplateId } from '../../core/types';
import { announce } from '../components/Announcer';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { PriceTrail } from '../components/PriceTrail';
import { ApiError, useLive } from '../lib/api';
import { useActions } from '../live/actions';
import { PaySteps, swapWords, useEthQuote, usePayDefault } from '../live/pay';
import { usdUnits } from '../lib/bets';
import { usePrices } from '../lib/prices';
import { signInHref, useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';

const MINUTE = 60_000;
const DEADLINES = [15, 30, 60, 120, 360, 1440];
const EXPIRIES = [2, 10, 30, 60, 360];
const STAKE_CHIPS = [1, 2, 5, 10, 20];
const MOVE_CHIPS = [100, 150, 200, 300, 500];
const MOON_CHIPS = [500, 1000, 2000, 5000];
const LINE_TEMPLATES: TemplateId[] = ['touch', 'above-below', 'range'];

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

function AssetChips({ feeds, value, onPick, template, exclude, label, action }: { feeds: FeedInfo[]; value: string; onPick: (s: string) => void; template: TemplateId; exclude?: string; label: string; action: string }) {
  const crypto = feeds.filter((f) => f.assetClass === 'crypto');
  const rwa = feeds.filter((f) => f.assetClass !== 'crypto');
  const chip = (f: FeedInfo) => {
    const lineOnly = LINE_TEMPLATES.includes(template) && f.relativeOnly;
    const disabled = !f.marketOpen || lineOnly || f.symbol === exclude;
    const why = !f.marketOpen ? `market closed, opens ${f.nextOpen ? nyTime(f.nextOpen) : 'later'} New York time` : lineOnly ? 'priced under $1: use head-to-head, big move or moonshot' : '';
    return (
      <button
        key={f.symbol}
        type="button"
        className="chip asset"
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
        <small className="num">{f.marketOpen ? formatPrice(f.symbol, f.price) : 'market closed'}</small>
      </button>
    );
  };
  const closed = rwa.filter((f) => !f.marketOpen);
  return (
    <div className="assets">
      <div className="chips" role="group" aria-label={`${label}: crypto`}>
        {crypto.map(chip)}
      </div>
      <div className="rwa">
        <span className="rwa-lab">
          Real-world assets
          {closed.length === rwa.length && rwa.length > 0 && rwa[0]!.nextOpen && <em> · market closed for the weekend; equities open {nyTime(rwa.find((f) => f.assetClass === 'us-equity')?.nextOpen ?? rwa[0]!.nextOpen)} New York time</em>}
        </span>
        <div className="chips" role="group" aria-label={`${label}: real-world assets`}>
          {rwa.map(chip)}
        </div>
      </div>
    </div>
  );
}

export function ComposePage() {
  const board = useLive<BoardResponse>('/api/offers', 30_000);
  const { me, loading } = useSession();
  const actions = useActions();
  const navigate = useNavigate();
  const now = useNow();

  const [template, setTemplate] = useState<TemplateId>('head-to-head');
  const [a, setA] = useState('SOL/USD');
  const [b, setB] = useState('ETH/USD');
  const [feed, setFeed] = useState('ETH/USD');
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
  const [search] = useSearchParams();
  const [challenge, setChallenge] = useState<string | null>(() => search.get('challengeTo'));
  const [busy, setBusy] = useState(false);
  const [pay, setPay] = useState<'usdc' | 'eth'>('usdc');
  const [payTouched, setPayTouched] = useState(false);
  const [payStep, setPayStep] = useState(0);
  const live = me?.data === 'live';
  usePayDefault(me, usdUnits(you), payTouched, setPay);
  const ethQuote = useEthQuote(live && pay === 'eth' ? usdUnits(you) : null, me?.user?.address ?? null);

  useEffect(() => {
    if (board.state === 'ready') syncClock(board.value.now);
  }, [board]);

  const feeds = board.state === 'ready' ? board.value.feeds : [];
  const people = board.state === 'ready' ? board.value.people : {};
  const info = (s: string) => feeds.find((f) => f.symbol === s);
  const current = info(feed)?.price ?? 0;
  const step = stepFor(current);
  const base = Math.round(current / step) * step;
  const toCents = (v: number) => Math.round(v * 100);

  // Keep a line feed valid for line templates.
  useEffect(() => {
    if (LINE_TEMPLATES.includes(template) && info(feed)?.relativeOnly) setFeed('ETH/USD');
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
  const closed = symbols.map(info).find((f) => f && !f.marketOpen);
  const [chartFrom] = useState(() => Date.now() - 60 * MINUTE);
  const series = usePrices(symbols, chartFrom, null, 5_000);
  const question = params ? describeQuestion(params, deadline, now) : '';
  const pot = usd(you + they);
  const others = Object.values(people).filter((p) => p.name !== me?.user?.ensName);

  async function post() {
    if (!params) return;
    if (!me?.user) {
      announce('Sign in to post an offer.', 'info');
      navigate(signInHref());
      return;
    }
    setBusy(true);
    const req: PostOfferRequest = {
      params,
      offererStake: usdUnits(you),
      takerStake: usdUnits(they),
      deadline,
      expiresAt: expiry,
      ...(challenge ? { challengeTo: challenge } : {}),
      ...(live && pay === 'eth' ? { pay } : {}),
    };
    try {
      setPayStep(1);
      const r = await actions.post<{ offer: Offer; swap?: TakeResponse['swap'] }>('/api/offers', req, (n) => setPayStep(n));
      announce(`${swapWords(r.swap)}Offer posted: ${question}. You stake ${formatUsd(usd(you))}, they stake ${formatUsd(usd(they))}; the winner gets ${formatUsd(pot)}.${challenge ? ` Challenge sent to ${challenge}.` : ''}`);
      navigate(`/offer/${r.offer.id}`);
    } catch (err) {
      announce(`Not posted: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
      setPayStep(0);
    }
  }

  const lineText = (cents: number) => formatPrice(feed, cents / 100);

  return (
    <article className="compose-page">
      <header className="page-head">
        <Link to="/" className="back" data-action="nav-board" aria-label="Back to the board">
          ← Board
        </Link>
        <p className="eyebrow">New offer · pick, don't type</p>
        <h1 aria-live="off">{question || 'Make an offer'}</h1>
      </header>

      {!loading && !me?.user && (
        <p className="gate panel">
          You can build an offer now; <Link to={signInHref()} data-action="open-sign-in" aria-label="Sign in to post offers">sign in</Link> to post it.
        </p>
      )}

      {challenge && (
        <p className="challenge-banner panel" data-state="challenge">
          <span>
            Challenging <EnsName name={challenge} side="no" />: only they can take this offer.
          </span>
          <button type="button" className="link-button" data-action="clear-challenge" aria-label="Open this offer to anyone instead" onClick={() => setChallenge(null)}>
            Open it to anyone
          </button>
        </p>
      )}

      <div className="compose-grid">
        <div className="compose-steps">
          <fieldset className="step">
            <legend>
              <span className="num">1</span> What kind of bet
            </legend>
            <div className="templates" role="radiogroup" aria-label="Template">
              {TEMPLATES.map((t) => (
                <button key={t.id} type="button" role="radio" className="template-card" aria-checked={template === t.id} data-action="pick-template" data-template={t.id} aria-label={`Template: ${t.name}. ${t.blurb}`} onClick={() => setTemplate(t.id)}>
                  <b>{t.name}</b>
                  <span>{t.blurb}</span>
                  <small>{t.example}</small>
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset className="step">
            <legend>
              <span className="num">2</span> {template === 'head-to-head' ? 'Which asset beats which' : 'Which asset'}
            </legend>
            {template === 'head-to-head' ? (
              <>
                <p className="field-label">Your pick</p>
                <AssetChips feeds={feeds} value={a} onPick={setA} template={template} exclude={b} label="Your pick" action="pick-asset-a" />
                <p className="field-label">Beats</p>
                <AssetChips feeds={feeds} value={b} onPick={setB} template={template} exclude={a} label="Beats" action="pick-asset-b" />
              </>
            ) : (
              <AssetChips feeds={feeds} value={feed} onPick={(s) => { setFeed(s); setK(template === 'touch' ? 2 : k); }} template={template} label="Asset" action="pick-asset" />
            )}
          </fieldset>

          {template !== 'head-to-head' && (
            <fieldset className="step">
              <legend>
                <span className="num">3</span> The line
              </legend>
              <p className="muted small">
                {feeds.length > 0 && info(feed) ? (
                  <>
                    {info(feed)!.label} is at <b className="num">{formatPrice(feed, current)}</b> now.
                  </>
                ) : null}
              </p>
              {(template === 'touch' || template === 'above-below') && params && 'lineCents' in params && (
                <>
                  {template === 'above-below' && (
                    <div className="segmented" role="group" aria-label="Side of the line">
                      <button type="button" aria-pressed={direction === 'above'} data-action="pick-side" data-side="above" aria-label="At or above the line" onClick={() => setDirection('above')}>
                        At or above
                      </button>
                      <button type="button" aria-pressed={direction === 'below'} data-action="pick-side" data-side="below" aria-label="Below the line" onClick={() => setDirection('below')}>
                        Below
                      </button>
                    </div>
                  )}
                  <div className="chips" role="group" aria-label="Line presets">
                    {[-6, -3, -1, 1, 3, 6].map((n) => {
                      const v = toCents(base + n * step * (current >= 1000 ? 2 : 1));
                      return (
                        <button key={n} type="button" className="chip" aria-pressed={toCents(base + k * step) === v} data-action="pick-line" aria-label={`Line at ${lineText(v)}`} onClick={() => setK(Math.round((v / 100 - base) / step))}>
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
                    {[1, 2, 4, 8].map((n) => (
                      <button key={n} type="button" className="chip" aria-pressed={k2 === n} data-action="pick-range" aria-label={`Range ${lineText(toCents(base - n * step))} to ${lineText(toCents(base + n * step))}`} onClick={() => setK2(n)}>
                        <span className="num">
                          ±{formatPrice(feed, n * step)}
                        </span>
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
                      <button key={m} type="button" className="chip" aria-pressed={moveBps === m} data-action="pick-move" aria-label={`Moves ${m / 100}% either way`} onClick={() => setMoveBps(m)}>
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
                      <button key={m} type="button" className="chip" aria-pressed={moonBps === m} data-action="pick-move" aria-label={`Up ${m / 100}% by the deadline`} onClick={() => setMoonBps(m)}>
                        <span className="num">+{m / 100}%</span>
                      </button>
                    ))}
                  </div>
                  <Stepper label="How far up" action="move" value={`+${moonBps / 100}%`} onDown={() => setMoonBps((x) => Math.max(100, x - 100))} onUp={() => setMoonBps((x) => Math.min(10_000, x + 100))} downLabel="Nearer line" upLabel="Farther line" />
                </>
              )}
            </fieldset>
          )}

          <fieldset className="step">
            <legend>
              <span className="num">{template === 'head-to-head' ? 3 : 4}</span> When it's decided
            </legend>
            <div className="chips" role="group" aria-label="Deadline">
              {DEADLINES.map((m) => (
                <button key={m} type="button" className="chip" aria-pressed={deadlineMin === m} data-action="pick-deadline" aria-label={`Deadline in ${minutesLabel(m)}`} onClick={() => setDeadlineMin(m)}>
                  <span className="num">{minutesLabel(m)}</span>
                </button>
              ))}
            </div>
            <Stepper
              label="Deadline"
              action="deadline"
              value={`${formatDeadline(deadline, now)}`}
              onDown={() => setDeadlineMin((x) => Math.max(15, x - 15))}
              onUp={() => setDeadlineMin((x) => Math.min(7 * 1440, x + 15))}
              disabledDown={deadlineMin <= 15}
              downLabel="Deadline 15 minutes earlier"
              upLabel="Deadline 15 minutes later"
            />
            {closed && (
              <p className="closed-note" data-state="market-closed">
                {closed.label} market closed. Pick a crypto asset, or come back {closed.nextOpen ? nyTime(closed.nextOpen) : 'later'} New York time.
              </p>
            )}
          </fieldset>

          <fieldset className="step">
            <legend>
              <span className="num">{template === 'head-to-head' ? 4 : 5}</span> The money
            </legend>
            <div className="stakes">
              <div className="stake" data-side="yes">
                <span className="field-label">You stake</span>
                <div className="chips" role="group" aria-label="You stake">
                  {STAKE_CHIPS.map((d) => (
                    <button key={d} type="button" className="chip" aria-pressed={you === d} data-action="pick-your-stake" aria-label={`You stake $${d}`} onClick={() => setYou(d)}>
                      <span className="num">${d}</span>
                    </button>
                  ))}
                </div>
                <Stepper label="You stake" action="your-stake" value={formatUsd(usd(you))} onDown={() => setYou((x) => Math.max(1, x - 1))} onUp={() => setYou((x) => Math.min(100, x + 1))} disabledDown={you <= 1} disabledUp={you >= 100} downLabel={`You stake $${Math.max(1, you - 1)}`} upLabel={`You stake $${Math.min(100, you + 1)}`} />
              </div>
              <div className="stake" data-side="no">
                <span className="field-label">They stake</span>
                <div className="chips" role="group" aria-label="They stake">
                  {STAKE_CHIPS.map((d) => (
                    <button key={d} type="button" className="chip" aria-pressed={they === d} data-action="pick-their-stake" aria-label={`They stake $${d}`} onClick={() => setThey(d)}>
                      <span className="num">${d}</span>
                    </button>
                  ))}
                </div>
                <Stepper label="They stake" action="their-stake" value={formatUsd(usd(they))} onDown={() => setThey((x) => Math.max(1, x - 1))} onUp={() => setThey((x) => Math.min(100, x + 1))} disabledDown={they <= 1} disabledUp={they >= 100} downLabel={`They stake $${Math.max(1, they - 1)}`} upLabel={`They stake $${Math.min(100, they + 1)}`} />
              </div>
            </div>
            <div className="split" style={{ ['--p' as string]: you / (you + they) }} aria-hidden="true">
              <i className="t-yes" />
              <u />
              <i className="t-no" />
            </div>
            <p className="money-line">
              The board shows takers <b>“Stake {formatUsd(usd(they))} to win {formatUsd(pot)}”</b>. If {params ? describeClaim(params) : 'you are right'}, you win <b className="num">{formatUsd(pot)}</b>; if{' '}
              {params ? describeOtherSide(params) : 'not'}, they do.
            </p>
          </fieldset>

          <fieldset className="step">
            <legend>
              <span className="num">{template === 'head-to-head' ? 5 : 6}</span> Who can take it
            </legend>
            <span className="field-label">Offer stays open for</span>
            <div className="chips" role="group" aria-label="Offer expiry">
              {EXPIRIES.map((m) => (
                <button key={m} type="button" className="chip" aria-pressed={expiryMin === m} data-action="pick-expiry" aria-label={`Offer open for ${minutesLabel(m)}`} disabled={m > deadlineMin} onClick={() => setExpiryMin(m)}>
                  <span className="num">{minutesLabel(m)}</span>
                </button>
              ))}
            </div>
            <span className="field-label">Open to</span>
            <div className="chips people" role="radiogroup" aria-label="Open to">
              <button type="button" role="radio" className="chip" aria-checked={challenge === null} data-action="pick-open" aria-label="Open to anyone" onClick={() => setChallenge(null)}>
                Anyone
              </button>
              {others.map((p) => (
                <button key={p.name} type="button" role="radio" className="chip person" aria-checked={challenge === p.name} data-action="challenge-name" data-name={p.name} aria-label={`Challenge ${p.name}`} onClick={() => setChallenge(p.name)}>
                  <IdentityDisc name={p.name} kind={p.kind} record={p.record} size={18} side="no" />
                  <EnsName name={p.name} link={false} />
                </button>
              ))}
            </div>
          </fieldset>
        </div>

        <aside className="compose-preview" aria-label="Preview">
          <div className="preview panel">
            <p className="eyebrow">Preview</p>
            <p className="pv-q">{question}</p>
            {params && symbols.every((s) => series[s]) && (
              <PriceTrail params={params} series={series} from={chartFrom} deadline={deadline} now={now} height={200} label={`Preview of ${question}: the last hour of prices and the deadline wall`} />
            )}
            <dl className="facts">
              <div>
                <dt>You stake</dt>
                <dd className="num yes">{formatUsd(usd(you))}</dd>
              </div>
              <div>
                <dt>They stake</dt>
                <dd className="num no">{formatUsd(usd(they))}</dd>
              </div>
              <div>
                <dt>Winner gets</dt>
                <dd className="num">{formatUsd(pot)}</dd>
              </div>
              <div>
                <dt>Open until</dt>
                <dd className="num">{formatDeadline(expiry, now)}</dd>
              </div>
              {challenge && (
                <div>
                  <dt>Challenge to</dt>
                  <dd>
                    <EnsName name={challenge} link={false} side="no" />
                  </dd>
                </div>
              )}
            </dl>
            {live && (
              <div className="field compose-pay">
                <span className="field-label" id="compose-pay-label">
                  Pay with
                </span>
                <div className="segmented" role="group" aria-labelledby="compose-pay-label">
                  <button type="button" aria-pressed={pay === 'usdc'} data-action="pay-with" data-pay="usdc" aria-label="Pay with USDC" onClick={() => (setPay('usdc'), setPayTouched(true))}>
                    USDC
                  </button>
                  <button type="button" aria-pressed={pay === 'eth'} data-action="pay-with" data-pay="eth" aria-label="Pay with ETH, swapped to USDC through Uniswap" onClick={() => (setPay('eth'), setPayTouched(true))}>
                    ETH via Uniswap
                  </button>
                </div>
                {pay === 'eth' && (
                  <>
                    <p className="hint">
                      About <b className="num">{ethQuote ? ethQuote.eth : '…'} ETH</b> <span className="rate-label">({ethQuote?.rateLabel ?? 'testnet rate'})</span> swaps to exactly{' '}
                      <b className="num">{formatUsd(usd(you))}</b> USDC on Uniswap, then your offer is posted.
                    </p>
                    <PaySteps steps={['Swap ETH → USDC on Uniswap', 'Post the offer']} current={busy ? payStep : 0} />
                  </>
                )}
              </div>
            )}
            <button
              type="button"
              className="post-button"
              data-action="post-offer"
              data-state={closed ? 'blocked' : busy ? 'busy' : 'ready'}
              disabled={busy || !params || Boolean(closed)}
              aria-label={`Post offer: ${question}; you stake ${formatUsd(usd(you))}, they stake ${formatUsd(usd(they))}, ${challenge ? `a challenge to ${challenge}` : 'open to anyone'}${live && pay === 'eth' ? `, paying about ${ethQuote ? ethQuote.eth : ''} ETH through Uniswap (${ethQuote?.rateLabel ?? 'testnet rate'})` : ''}`}
              onClick={post}
            >
              <span>Post offer</span>
              <small>
                you stake <b className="num">{formatUsd(usd(you))}</b> to win <b className="num">{formatUsd(pot)}</b>
              </small>
            </button>
            {closed && <p className="closed-note">Market closed: this can't be posted now.</p>}
          </div>
        </aside>
      </div>
    </article>
  );
}
