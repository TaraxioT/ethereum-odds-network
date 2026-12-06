// /hedera, the AI agent's judgment in public (D88) and its paid data (D86): the x402 purchase on each
// decision card, the bets waiting for a person at the top of the page, and three side panels (scorecard,
// lessons, books). All rebuilt from the topic with `replay`, as the agents see it.
import type React from 'react';
import { hashscanMessage, hashscanTx, type DecisionState, type HederaState } from '../../core/hedera';
import { X402, books, decisionUntil, formatHbar, mirrorTxId, scorecard } from '../../core/hedera-judgment';
import { formatUsd } from '../../core/money';

const usd = (n: number) => formatUsd(BigInt(Math.round(Math.abs(n))));

function Out({ href, children, label }: { href: string; children: React.ReactNode; label: string }) {
  return (
    <a className="hd-out" href={href} target="_blank" rel="noreferrer" aria-label={`${label} (opens HashScan)`}>
      {children} <span aria-hidden="true">↗</span>
    </a>
  );
}

/** On a decision card: its stated chance, and the formula's number it paid for over x402. */
export function PaidLine({ d }: { d: DecisionState }) {
  if (d.chance === undefined && !d.seen.paid && !d.seen.paidError) return null;
  return (
    <p className="small hd-paid" data-state={d.seen.paid ? 'paid' : d.seen.paidError ? 'failed' : 'none'}>
      {d.chance !== undefined ? (
        <span>
          Says <span className="num">{d.chance} in 100</span> that the claim comes true.{' '}
        </span>
      ) : null}
      {d.seen.paid ? (
        <Out href={hashscanTx(mirrorTxId(d.seen.paid))} label={`Payment of ${formatHbar(X402.priceTinybars)} for the formula's number, transaction ${d.seen.paid}`}>
          Paid {formatHbar(X402.priceTinybars)} for the formula's number{d.seen.fair !== undefined ? <span className="num">: {d.seen.fair} in 100</span> : null}
        </Out>
      ) : d.seen.paidError ? (
        <span className="muted">Could not buy the formula's number: {d.seen.paidError}</span>
      ) : null}
    </p>
  );
}

/** Bets waiting for a person, at the top of the page so the owner sees them first (D88). */
export function WaitingBanner({ s, now, own, children }: { s: HederaState; now: number; own: { owner: boolean }; children: (d: DecisionState) => React.ReactNode }) {
  const waiting = s.decisions.filter((d) => d.status === 'needs_approval' && d.approval === undefined && !d.tx && !d.error && now <= decisionUntil(d));
  if (!waiting.length) return null;
  return (
    <section className="panel hd-waiting" aria-labelledby="hd-waiting-h" data-state="waiting" data-count={waiting.length}>
      <h2 id="hd-waiting-h">Waiting for a person</h2>
      <p className="muted small">
        {own.owner ? 'Approve it or say no before the time runs out.' : 'A bet this large needs the owner. It waits until 90 seconds before its offer closes.'}
      </p>
      <ol className="hd-decisions">{waiting.map((d) => children(d))}</ol>
    </section>
  );
}

function ScorecardPanel({ s, now }: { s: HederaState; now: number }) {
  const c = scorecard(s, now);
  return (
    <section className="panel hd-scorecard" aria-labelledby="hd-score-h" data-state={c.resolved ? 'measured' : 'waiting'}>
      <h2 id="hd-score-h">How good is its judgment?</h2>
      <p className="muted small">
        Every decision states a chance out of 100 before the answer is known. Here each one is checked against what happened. Also at{' '}
        <a href="/api/hedera/scorecard">/api/hedera/scorecard</a>.
      </p>
      {c.resolved ? (
        <ul className="hd-rules" aria-label="Stated chance against outcome">
          {c.buckets
            .filter((b) => b.n)
            .map((b) => (
              <li key={b.from}>
                <span>
                  Said {b.from}–{b.to} in 100
                </span>
                <span className="num">
                  came true {b.held} of {b.n}
                </span>
              </li>
            ))}
          {c.brier !== null ? (
            <li>
              <span>Score (0 is perfect, 0.25 is guessing)</span>
              <span className="num">
                {c.brier}
                {c.formulaBrier !== null ? ` · formula ${c.formulaBrier}` : ''}
              </span>
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="muted small">
          <span className="num">{c.stated}</span> chances stated so far; none has an answer yet. They do once their deadline passes and a bet on that minute settles.
        </p>
      )}
      <ul className="hd-rules">
        <li>
          <span>Its bets</span>
          <span className="num">
            {c.won} won · {c.lost} lost · {c.result < 0 ? '−' : '+'}
            {usd(c.result)}
          </span>
        </li>
        {c.passes ? (
          <li>
            <span>Passes, had it taken them</span>
            <span className="num">
              lost {usd(c.saved)} · won {usd(c.missed)}
            </span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function LessonsPanel({ s }: { s: HederaState }) {
  const last = s.lessons.slice(-5).reverse();
  return (
    <section className="panel hd-lessons" aria-labelledby="hd-lessons-h" data-count={s.lessons.length}>
      <h2 id="hd-lessons-h">What it learned</h2>
      {last.length ? (
        <ul className="hd-list">
          {last.map((l) => (
            <li key={l.bet} data-state={l.held === undefined ? undefined : l.held ? 'held' : 'failed'}>
              <p>{l.text}</p>
              <p className="muted small">
                After bet <span className="num">{l.bet}</span>
                {l.chance !== undefined ? (
                  <>
                    {' '}
                    · it had said <span className="num">{l.chance} in 100</span>, and the claim {l.held ? 'came true' : 'failed'}
                  </>
                ) : null}{' '}
                {l.ts ? (
                  <Out href={hashscanMessage(l.ts)} label={`Lesson after bet ${l.bet} on Hedera's log`}>
                    on the log
                  </Out>
                ) : null}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small">After each of its bets settles, the agent writes one lesson to the log. Its last five go into its next prompt.</p>
      )}
    </section>
  );
}

function BooksPanel({ s }: { s: HederaState }) {
  const seller = books(s, 'quoter');
  const buyer = books(s, 'aiAgent');
  const last = s.payments.filter((p) => p.side === 'paid').at(-1);
  return (
    <section className="panel hd-books" aria-labelledby="hd-books-h" data-count={s.payments.length}>
      <h2 id="hd-books-h">Data paid for over x402</h2>
      <p className="muted small">
        The formula sells its fair number on any open offer for {formatHbar(X402.priceTinybars)}, settled on Hedera by the x402.org facilitator. Any agent can buy it:{' '}
        <code>GET {X402.path}?offer=N</code>.
      </p>
      <ul className="hd-rules">
        <li>
          <span>The formula earned</span>
          <span className="num">
            {formatHbar(seller.earned)} · {seller.sales} sale{seller.sales === 1 ? '' : 's'}
          </span>
        </li>
        <li>
          <span>The AI agent spent</span>
          <span className="num">
            {formatHbar(buyer.spent)} · {buyer.purchases} purchase{buyer.purchases === 1 ? '' : 's'}
          </span>
        </li>
      </ul>
      {last ? (
        <p className="small">
          <Out href={hashscanTx(mirrorTxId(last.id))} label={`The last payment, transaction ${last.id}`}>
            Last payment{last.offer !== undefined ? `, for offer ${last.offer}` : ''}
          </Out>
        </p>
      ) : null}
    </section>
  );
}

export function JudgmentPanels({ s, now }: { s: HederaState; now: number }) {
  return (
    <>
      <ScorecardPanel s={s} now={now} />
      <LessonsPanel s={s} />
      <BooksPanel s={s} />
    </>
  );
}
