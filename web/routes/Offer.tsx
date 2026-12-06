// One open offer (D59), in the same card anatomy as the home feed: who and
// their record, the question, the offerer's pitch, four facts in money, one
// plain line on what taking means, part amounts as chips, and one big filled
// TAKE button that shows the transaction's progress on itself. How the stake
// is paid stays out of sight. Under the card: the price so far, and who has
// already taken part of it.

import { useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import type { OfferResponse, TakeResponse } from '../../core/api';
import { assetLabel, describeOtherSide, describeQuestion, formatDeadline, templateName } from '../../core/describe';
import { nameText } from '../lib/names';
import { formatUsd, payoutFor } from '../../core/money';
import { feedsOf } from '../../core/settle';
import type { Offer } from '../../core/types';
import { announce } from '../components/Announcer';
import { Card, CardAct, CardQ, CardWho, Facts, Quote, Stamp, type FactCell } from '../components/Card';
import { Countdown } from '../components/Countdown';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { PriceTrail } from '../components/PriceTrail';
import { TxButton, useTxProgress } from '../components/TxButton';
import { ApiError, useLive, useChainWait } from '../lib/api';
import { remaining, takeQuote } from '../lib/bets';
import { circuitColor, rememberKinds } from '../lib/circuit';
import { usePrices } from '../lib/prices';
import { signInHref, useSession } from '../lib/session';
import { syncClock, useNow } from '../lib/time';
import { useActions } from '../live/actions';
import { swapWords } from '../live/pay';

export function OfferPage() {
  const { id = '' } = useParams();
  const res = useLive<OfferResponse>(`/api/offers/${encodeURIComponent(id)}`, 10_000);
  const waitingForChain = useChainWait(res);
  const now = useNow();
  const { me } = useSession();
  const actions = useActions();
  const navigate = useNavigate();
  const [amount, setAmount] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const tx = useTxProgress();

  useEffect(() => {
    if (res.state !== 'ready') return;
    syncClock(res.value.now);
    rememberKinds(res.value.people);
  }, [res]);

  const offer = res.state === 'ready' ? res.value.offer : null;
  const feeds = offer ? feedsOf(offer.params) : [];
  const [chartFrom] = useState(() => Date.now() - 45 * 60_000);
  const series = usePrices(feeds, chartFrom, offer ? offer.deadline : null, 5_000);

  if (res.state === 'loading') {
    return (
      <article className="offer-page" data-state="loading" aria-busy="true">
        <div className="card offer-skel" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <p className="loading">Loading the offer…</p>
      </article>
    );
  }
  if (waitingForChain) {
    return (
      <article className="offer-page" data-state="waiting" aria-busy="true">
        <div className="card offer-skel" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <p className="loading" role="status">
          Waiting for the chain: this offer is on its way into a block. It opens here as soon as it is read.
        </p>
      </article>
    );
  }
  if (res.state === 'error' || !offer) {
    return (
      <section className="arena-missing" data-state="error">
        <h1 className="page-title">No such offer</h1>
        <p className="page-lede">{res.state === 'error' ? res.message : ''}</p>
        <div className="arena-missing-act">
          <button type="button" className="btn" data-tone="quiet" data-action="retry" aria-label="Try loading this offer again" onClick={res.reload}>
            Try again
          </button>
          <Link to="/" className="btn" data-action="nav-board" aria-label="Back to the odds">
            Back to the odds
          </Link>
        </div>
      </section>
    );
  }

  const { people, takeOptions, blocked, bets } = res.value;
  const who = offer.offerer.ensName;
  const viewer = me?.user?.ensName ?? null;
  const mine = viewer === who;
  const challengeBlocks = !!offer.challengeTo && !!viewer && offer.challengeTo !== viewer && !mine;
  const chosen = amount && takeOptions.includes(amount) ? amount : (takeOptions[0] ?? remaining(offer).toString());
  const quote = takeQuote(offer, chosen);
  const q = describeQuestion(offer.params, offer.deadline, now);
  const state = blocked ? (offer.status === 'taken' ? 'taken' : 'closed') : 'open';
  const pitch = (offer as Offer & { pitch?: string }).pitch;
  const taken = BigInt(offer.takenStake ?? '0');
  const facts: FactCell[] = [
    { label: 'You stake', value: formatUsd(quote.stake), id: 'stake' },
    { label: 'You win', value: formatUsd(quote.win), tone: 'cta', id: 'win' },
    { label: 'Settles in', value: <Countdown deadline={offer.deadline} label="Settles in" />, tone: 'plain', id: 'settles' },
    taken > 0n ? { label: 'Taken so far', value: formatUsd(taken), id: 'taken' } : { label: 'Pot', value: formatUsd(payoutFor(offer.offererStake, offer.takerStake)), id: 'pot' },
  ];

  async function take() {
    if (!me?.user) {
      announce('Sign in to take this offer.', 'info');
      navigate(signInHref());
      return;
    }
    try {
      const r = await actions.post<TakeResponse>(`/api/offers/${offer!.id}/take`, { amount: chosen }, tx.onProgress, 'Take the bet');
      announce(`${swapWords(r.swap)}You took ${who}'s offer: stake ${formatUsd(quote.stake)} to win ${formatUsd(quote.win)}. Bet ${r.bet.id} is live.`);
      // Hand the bet over so the Arena draws at once.
      navigate(`/bet/${r.bet.id}`, { state: { bet: r.bet } });
    } catch (err) {
      const why = err instanceof ApiError || err instanceof Error ? err.message : String(err);
      tx.fail(why, 'Take the bet');
      announce(`Not taken: ${why}`, 'error');
      res.reload();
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

  let act: ReactNode;
  if (blocked) {
    act = (
      <CardAct line={<span className="blocked" data-state="blocked">{blocked}</span>}>
        <Stamp tone="plain">{state === 'taken' ? 'Taken' : 'Closed'}</Stamp>
      </CardAct>
    );
  } else if (mine) {
    act = (
      <CardAct
        line={
          <>
            Your odds. <b className="num">{formatUsd(remaining(offer))}</b> of {formatUsd(offer.takerStake)} is still open to take.
          </>
        }
      >
        <button type="button" className="btn" data-tone="quiet" data-action="cancel-offer" disabled={busy} aria-label={`Cancel your offer: ${q}`} onClick={cancel}>
          {busy ? 'Cancelling…' : 'Cancel offer'}
        </button>
      </CardAct>
    );
  } else if (challengeBlocks) {
    act = (
      <CardAct
        line={
          <span className="blocked">
            A challenge to <EnsName name={offer.challengeTo!} />. Only they can take it.
          </span>
        }
      >
        <button type="button" className="btn" disabled data-action="take-locked" aria-label={`Only ${offer.challengeTo} can take this offer`}>
          Only {nameText(offer.challengeTo!)}
        </button>
      </CardAct>
    );
  } else {
    act = (
      <CardAct
        line={
          <>
            Take it and you say <b>{describeOtherSide(offer.params)}</b>. If you're right, you get <b className="num">{formatUsd(quote.win)}</b>.
          </>
        }
      >
        {takeOptions.length > 1 && (
          <div className="offer-amounts">
            <span className="section-head" id="amount-label">
              How much to take
            </span>
            <div className="chips" role="radiogroup" aria-labelledby="amount-label">
              {takeOptions.map((a) => {
                const tq = takeQuote(offer, a);
                return (
                  <button key={a} type="button" role="radio" aria-checked={a === chosen} data-action="take-amount" data-amount={a} aria-label={`Take part: stake ${formatUsd(tq.stake)} to win ${formatUsd(tq.win)}`} onClick={() => setAmount(a)}>
                    <b className="num">{formatUsd(tq.stake)}</b>
                    <span className="chip-word">to win</span>
                    <b className="num">{formatUsd(tq.win)}</b>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <TxButton progress={tx.progress} action="take" className="stake-button take-big" block heldLabel="Opening the Arena" label={`Take ${who}'s offer: stake ${formatUsd(quote.stake)} to win ${formatUsd(quote.win)}`} onClick={take}>
          Take <b className="num">{formatUsd(quote.stake)}</b>
        </TxButton>
      </CardAct>
    );
  }

  return (
    <article className="offer-page" data-state={state} data-offer={offer.id}>
      <div className="arena-top">
        <Link to="/" className="arena-back" data-action="nav-board" aria-label="Back to the odds">
          ← Odds
        </Link>
        <span className="section-head">{offer.challengeTo ? 'A challenge' : 'Open odds'}</span>
      </div>

      <Card variant={offer.challengeTo ? 'callout' : 'odds'} as="div" id={offer.id} light={circuitColor(who, offer.offerer.kind)} state={state} className="offer-card">
        <CardWho name={who} kind={offer.offerer.kind} record={people[who]?.record ?? null} aside={<span className="offer-open">open <Countdown deadline={offer.expiresAt} label="Offer expires in" /></span>} />
        <CardQ>{q}</CardQ>
        {pitch && <Quote by={who}>{pitch}</Quote>}
        <Facts cells={facts} />
        {act}
        <p className="offer-small">
          {templateName(offer.template)} on {feeds.map(assetLabel).join(' and ')}, priced by Pyth. Settles {formatDeadline(offer.deadline, now)}. Open to {offer.challengeTo ? <EnsName name={offer.challengeTo} /> : 'anyone'} for <Countdown deadline={offer.expiresAt} />.
        </p>
      </Card>

      <section className="offer-price" aria-label="The price so far">
        <h2 className="section-head">The price</h2>
        <div className="trail-wrap">
          <PriceTrail
            params={offer.params}
            series={series}
            from={chartFrom}
            deadline={offer.deadline}
            now={now}
            height={180}
            label={`Price of ${feeds.map(assetLabel).join(' and ')} over the last 45 minutes, with the deadline wall`}
          />
        </div>
      </section>

      {bets.length > 0 && (
        <section className="offer-takers" aria-label="Taken so far">
          <h2 className="section-head">Taken so far</h2>
          <ol>
            {bets.map((b) => (
              <li key={b.id}>
                <IdentityDisc name={b.taker.ensName} kind={b.taker.kind} record={people[b.taker.ensName]?.record ?? null} size={24} />
                <EnsName name={b.taker.ensName} kind={b.taker.kind} />
                <b className="num money">{formatUsd(b.offer.takerStake)}</b>
                <Link to={`/bet/${b.id}`} data-action="open-bet" aria-label={`Open bet ${b.id}`}>
                  Arena →
                </Link>
              </li>
            ))}
          </ol>
        </section>
      )}
    </article>
  );
}
