// An open offer. The button is the quote: "Take: stake $2 to win $5". Take
// all of it or part of it, and pay in USDC or in ETH swapped through Uniswap.

import { useEffect, useState } from 'react';
import { PaySteps, usePayDefault, useEthQuote, swapWords } from '../live/pay';
import { Link, useNavigate, useParams } from 'react-router';
import type { OfferResponse, TakeResponse } from '../../core/api';
import { assetLabel, describeOtherSide, describeQuestion, formatDeadline, templateName } from '../../core/describe';
import { formatUsd } from '../../core/money';
import { feedsOf } from '../../core/settle';
import { announce } from '../components/Announcer';
import { Countdown } from '../components/Countdown';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { MoneyQuote } from '../components/MoneyQuote';
import { PriceTrail } from '../components/PriceTrail';
import { QuoteButton } from '../components/QuoteButton';
import { ApiError, useLive } from '../lib/api';
import { useActions } from '../live/actions';
import { remaining, takeQuote } from '../lib/bets';
import { usePrices } from '../lib/prices';
import { signInHref, useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';

export function OfferPage() {
  const { id = '' } = useParams();
  const res = useLive<OfferResponse>(`/api/offers/${encodeURIComponent(id)}`, 10_000);
  const now = useNow();
  const { me } = useSession();
  const actions = useActions();
  const navigate = useNavigate();
  const [amount, setAmount] = useState<string | null>(null);
  const [pay, setPay] = useState<'usdc' | 'eth'>('usdc');
  const [payTouched, setPayTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState(0);

  useEffect(() => {
    if (res.state === 'ready') syncClock(res.value.now);
  }, [res]);

  const offer = res.state === 'ready' ? res.value.offer : null;
  const takeOpts = res.state === 'ready' ? res.value.takeOptions : [];
  const stakeNow = offer ? takeQuote(offer, amount && takeOpts.includes(amount) ? amount : (takeOpts[0] ?? remaining(offer).toString())).stake : null;
  const live = me?.data === 'live';
  usePayDefault(me, stakeNow, payTouched, setPay);
  const ethQuote = useEthQuote(live && pay === 'eth' ? stakeNow : null, me?.user?.address ?? null);
  const feeds = offer ? feedsOf(offer.params) : [];
  const [chartFrom] = useState(() => Date.now() - 45 * 60_000);
  const series = usePrices(feeds, chartFrom, offer ? offer.deadline : null, 5_000);

  if (res.state === 'loading') return <p className="muted pad">Loading the offer…</p>;
  if (res.state === 'error' || !offer) {
    return (
      <section className="panel pad" data-state="error">
        <h1>No such offer</h1>
        <p className="muted">{res.state === 'error' ? res.message : ''}</p>
        <Link to="/">Back to the board</Link>
      </section>
    );
  }

  const { people, takeOptions, ethUsd, blocked, bets } = res.value;
  const viewer = me?.user?.ensName ?? null;
  const mine = viewer === offer.offerer.ensName;
  const challengeBlocks = offer.challengeTo && viewer && offer.challengeTo !== viewer && !mine;
  const chosen = amount && takeOptions.includes(amount) ? amount : (takeOptions[0] ?? remaining(offer).toString());
  const quote = takeQuote(offer, chosen);
  const q = describeQuestion(offer.params, offer.deadline, now);
  const state = blocked ? (offer.status === 'taken' ? 'taken' : 'closed') : 'open';
  const ethIn = (Number(quote.stake) / 1e6 / ethUsd) * 1.003;
  const p = people[offer.offerer.ensName];
  const ethWords = live ? (ethQuote ? `${ethQuote.eth} ETH through Uniswap (${ethQuote.rateLabel})` : 'ETH through Uniswap (testnet rate)') : `${ethIn.toFixed(5)} ETH through Uniswap`;
  const payWords = pay === 'eth' ? `paying about ${ethWords}` : 'paying in USDC';

  async function take() {
    if (!me?.user) {
      announce('Sign in to take this offer.', 'info');
      navigate(signInHref());
      return;
    }
    setBusy(true);
    try {
      setStep(1);
      const r = await actions.post<TakeResponse>(`/api/offers/${offer!.id}/take`, { amount: chosen, pay }, (n) => setStep(n));
      announce(`${swapWords(r.swap)}You took ${offer!.offerer.ensName}'s offer: stake ${formatUsd(quote.stake)} to win ${formatUsd(quote.win)}. Bet ${r.bet.id} is live.`);
      navigate(`/bet/${r.bet.id}`);
    } catch (err) {
      announce(`Not taken: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
      res.reload();
    } finally {
      setBusy(false);
      setStep(0);
    }
  }

  async function cancel() {
    setBusy(true);
    try {
      await actions.post(`/api/offers/${offer!.id}/cancel`, {});
      announce(`Offer cancelled: ${q}. Your stake of ${formatUsd(offer!.offererStake)} is back.`);
      res.reload();
    } catch (err) {
      announce(`Not cancelled: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <article className="offer-page" data-state={state} data-offer={offer.id}>
      <header className="page-head">
        <Link to="/" className="back" data-action="nav-board" aria-label="Back to the board">
          ← Board
        </Link>
        <p className="eyebrow">
          {templateName(offer.template)} · {feeds.map(assetLabel).join(' vs ')} on Pyth · settles {formatDeadline(offer.deadline, now)}
        </p>
        <h1>{q}</h1>
      </header>

      <div className="offer-grid">
        <section className="offer-main panel" aria-label="Take this offer">
          <div className="offerer">
            <IdentityDisc name={offer.offerer.ensName} kind={offer.offerer.kind} record={p?.record ?? null} side="yes" size={48} />
            <div>
              <EnsName name={offer.offerer.ensName} side="yes" />
              <span className="muted small">
                {offer.offerer.kind === 'agent' ? 'agent · ' : ''}
                {p ? `${p.record.won} won of ${p.record.won + p.record.lost}` : 'No record yet'} · says yes, and stakes <b className="num">{formatUsd(offer.offererStake)}</b>
              </span>
            </div>
          </div>
          <p className="your-side">
            You take the other side: <b>{describeOtherSide(offer.params)}</b>.
          </p>

          {blocked ? (
            <p className="blocked" data-state="blocked">
              {blocked}
            </p>
          ) : mine ? (
            <div className="mine">
              <p>
                This is your offer. <b className="num">{formatUsd(remaining(offer))}</b> of {formatUsd(offer.takerStake)} is still open to take.
              </p>
              <button type="button" className="btn" data-tone="danger" data-action="cancel-offer" disabled={busy} aria-label={`Cancel your offer: ${q}`} onClick={cancel}>
                Cancel offer
              </button>
            </div>
          ) : challengeBlocks ? (
            <p className="blocked">
              This is a challenge to <EnsName name={offer.challengeTo!} />. Only they can take it.
            </p>
          ) : (
            <>
              {takeOptions.length > 1 && (
                <div className="field">
                  <span className="field-label" id="amount-label">
                    How much to take
                  </span>
                  <div className="chips" role="radiogroup" aria-labelledby="amount-label">
                    {takeOptions.map((a) => {
                      const tq = takeQuote(offer, a);
                      return (
                        <button key={a} type="button" role="radio" className="chip" aria-checked={a === chosen} data-action="take-amount" data-amount={a} aria-label={`Take part: stake ${formatUsd(tq.stake)} to win ${formatUsd(tq.win)}`} onClick={() => setAmount(a)}>
                          <MoneyQuote stake={tq.stake} win={tq.win} size="sm" />
                        </button>
                      );
                    })}
                  </div>
                  <p className="hint" data-state="take-rule">
                    A take is at least $0.50 and leaves either nothing or at least $0.50 for the next taker.
                  </p>
                </div>
              )}
              <div className="field">
                <span className="field-label" id="pay-label">
                  Pay with
                </span>
                <div className="segmented" role="group" aria-labelledby="pay-label">
                  <button type="button" aria-pressed={pay === 'usdc'} data-action="pay-with" data-pay="usdc" aria-label="Pay with USDC" onClick={() => (setPay('usdc'), setPayTouched(true))}>
                    USDC
                  </button>
                  <button type="button" aria-pressed={pay === 'eth'} data-action="pay-with" data-pay="eth" aria-label="Pay with ETH, swapped to USDC through Uniswap" onClick={() => (setPay('eth'), setPayTouched(true))}>
                    ETH via Uniswap
                  </button>
                </div>
                <p className="hint">
                  {pay === 'eth' && live ? (
                    <>
                      About <b className="num">{ethQuote ? ethQuote.eth : '…'} ETH</b> <span className="rate-label">({ethQuote?.rateLabel ?? 'testnet rate'})</span> swaps to exactly{' '}
                      <b className="num">{formatUsd(quote.stake)}</b> USDC on Uniswap, then you take the bet. Sepolia pools aren't priced like mainnet, so this is not a price.
                    </>
                  ) : pay === 'eth' ? (
                    <>
                      About <b className="num">{ethIn.toFixed(5)} ETH</b> swaps to <b className="num">{formatUsd(quote.stake)}</b> USDC in the same approval, at ETH{' '}
                      <span className="num">${ethUsd.toLocaleString('en-US', { maximumFractionDigits: 0 })}</span>.
                    </>
                  ) : (
                    <>Your USDC goes into escrow in the odds contract until the deadline.</>
                  )}
                </p>
                {pay === 'eth' && live && <PaySteps steps={['Swap ETH → USDC on Uniswap', 'Take the bet']} current={busy ? step : 0} />}
              </div>
              <div className="take-row">
                <span className="take-lab">Take:</span>
                <QuoteButton
                  action="take"
                  size="lg"
                  stake={quote.stake}
                  win={quote.win}
                  state={busy ? 'busy' : 'ready'}
                  label={`Take ${offer.offerer.ensName}'s offer: stake ${formatUsd(quote.stake)} to win ${formatUsd(quote.win)}, ${payWords}`}
                  onClick={take}
                />
              </div>
            </>
          )}

          <dl className="facts">
            <div>
              <dt>Offer expires in</dt>
              <dd>
                <Countdown deadline={offer.expiresAt} label="Offer expires in" />
              </dd>
            </div>
            <div>
              <dt>Settles in</dt>
              <dd>
                <Countdown deadline={offer.deadline} label="Settles in" />
              </dd>
            </div>
            <div>
              <dt>Open to</dt>
              <dd>{offer.challengeTo ? <EnsName name={offer.challengeTo} /> : 'anyone'}</dd>
            </div>
          </dl>
        </section>

        <section className="offer-side" aria-label="The price and who has taken it">
          <PriceTrail
            params={offer.params}
            series={series}
            from={chartFrom}
            deadline={offer.deadline}
            now={now}
            height={220}
            label={`Price of ${feeds.map(assetLabel).join(' and ')} over the last 45 minutes, with the deadline wall`}
          />
          {bets.length > 0 && (
            <div className="panel takers">
              <h3>Taken so far</h3>
              <ol>
                {bets.map((b) => (
                  <li key={b.id}>
                    <EnsName name={b.taker.ensName} side="no" /> staked <b className="num">{formatUsd(b.offer.takerStake)}</b> ·{' '}
                    <Link to={`/bet/${b.id}`} data-action="open-bet" aria-label={`Open bet ${b.id}`}>
                      {b.id}
                    </Link>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>
      </div>
    </article>
  );
}
