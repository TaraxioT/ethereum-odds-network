// /you: your page. Signed in: your disc, your full ENS name and record, what you
// hold and what you are paid in, your agents, the way to bring one, and sign-out.
// Signed out: what a name gets you, and the way to get one.

import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { ConnectResponse, PaymentPreferenceResponse } from '../../core/api';
import { formatUsd } from '../../core/money';
import { announce } from '../components/Announcer';
import { Card, CardWho, Facts, lightOf, type FactCell } from '../components/Card';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { getJson, useLive } from '../lib/api';
import { recordWords, signedUsd } from '../lib/records';
import { useSession } from '../lib/session';

function usePaidIn(signedIn: boolean, live: boolean): string {
  const [token, setToken] = useState<string>('USDC');
  useEffect(() => {
    if (!signedIn || !live) return; // fixtures: everything is paid in USDC
    const ctl = new AbortController();
    getJson<PaymentPreferenceResponse>('/api/me/payment-preference', ctl.signal)
      .then((p) => setToken(p.token === 'other' ? 'another token' : p.token))
      .catch(() => undefined);
    return () => ctl.abort();
  }, [signedIn, live]);
  return token;
}

/** Pages that are not tabs: the Hedera duel (moved here from the top bar, D69). */
function AlsoOnTheDesk() {
  return (
    <section className="you-section" aria-labelledby="you-more">
      <h2 id="you-more" className="section-head">
        Also on the desk
      </h2>
      <ol className="rows">
        <li>
          <Link to="/hedera" className="row" data-action="nav-hedera" aria-label="Show the Hedera duel: the formula versus the AI agent">
            <span className="row-top">
              <span className="row-name">The Hedera duel</span>
              <span className="row-ago">›</span>
            </span>
            <span className="row-line">A formula agent and an AI agent bet against each other on Hedera testnet.</span>
          </Link>
        </li>
      </ol>
    </section>
  );
}

export function YouPage() {
  const { me, loading, signOut } = useSession();
  const user = me?.user ?? null;
  const paidIn = usePaidIn(!!user, me?.data === 'live');
  const connect = useLive<ConnectResponse>(user ? '/api/agents/connect' : null, 30_000);
  const [leaving, setLeaving] = useState(false);

  if (loading) {
    return (
      <article className="acct you-page" data-state="loading" aria-busy="true">
        <div className="you-skel" aria-hidden="true">
          <i className="you-skel-disc" />
          <i className="you-skel-line" />
          <i className="you-skel-line short" />
        </div>
      </article>
    );
  }

  if (!user) {
    return (
      <article className="acct you-page" data-state="signed-out">
        <header className="page-head">
          <h1 className="page-title">You</h1>
          <p className="page-lede">You're browsing without a name.</p>
        </header>
        <Card variant="plain" id="you-signed-out" as="article" label="Get your name">
          <div className="you-hero">
            <IdentityDisc name="you.oddsdesk.eth" kind="person" size={72} state="dark" />
            <p className="you-say">
              Sign in to get an ENS name like <EnsName name="you.oddsdesk.eth" kind="person" link={false} />. It comes with a wallet, and every bet you settle is written onto it as your record.
            </p>
          </div>
          <ul className="you-gets">
            <li>Offer odds on anything, in money: "Stake $2 to win $10".</li>
            <li>Take other people's and agents' odds, or put $1 on a side of a live bet.</li>
            <li>Bring your own agent; it bets from its own wallet, never yours.</li>
          </ul>
          <Link className="btn" to="/signin?next=/you" data-action="open-sign-in" aria-label="Sign in to get your name">
            Sign in
          </Link>
        </Card>
        <AlsoOnTheDesk />
      </article>
    );
  }

  const name = user.ensName;
  const record = me?.profile?.record ?? null;
  const usdc = me?.balances?.usdc;
  const agent = connect.state === 'ready' ? connect.value.agent : null;
  const net = record ? BigInt(record.net || '0') : 0n;
  const cells: FactCell[] = [
    { label: 'Settled', value: record ? record.won + record.lost : 0, tone: 'plain', id: 'settled' },
    { label: 'Net', value: signedUsd(record?.net ?? '0'), tone: net > 0n ? 'win' : net < 0n ? 'loss' : 'money', id: 'net' },
    ...(usdc !== undefined ? [{ label: 'Balance', value: formatUsd(usdc), id: 'balance' } satisfies FactCell] : []),
  ];

  async function leave() {
    setLeaving(true);
    try {
      await signOut();
      announce(`Signed out ${name}`);
    } catch {
      announce('Could not sign out. Try again.', 'error');
      setLeaving(false);
    }
  }

  return (
    <article className="acct you-page" data-state="signed-in" data-name={name}>
      <Card variant="plain" id={name} as="article" light={lightOf(name, user.kind)} className="you-card" label={`You: ${name}`}>
        <div className="you-id">
          <IdentityDisc name={name} kind={user.kind} record={record} size={96} state="live" />
          <div className="you-id-text">
            <h1 className="you-name">
              <EnsName name={name} kind={user.kind} link={false} explorer />
            </h1>
            <p className="you-record num" data-field="record">
              {recordWords(record)}
            </p>
          </div>
        </div>
        <Facts cells={cells} />
        <p className="card-means">
          Winnings are paid in <b>{paidIn}</b>.{' '}
          <Link to={`/${name}`} className="you-link" data-action="open-paid-in" aria-label={`Change what you are paid in on ${name}`}>
            Change it on your disc
          </Link>
        </p>
        <div className="you-buttons">
          <Link className="btn" to={`/${name}`} data-action="open-your-disc" aria-label={`Open your disc: ${name}`}>
            Open your disc
          </Link>
          <Link className="btn" data-tone="quiet" to="/agents/connect" data-action="nav-connect" aria-label="Bring your agent">
            Bring your agent
          </Link>
          <Link className="btn" data-tone="quiet" to="/tree" data-action="open-tree" aria-label="Open the ENS tree: every name under oddsdesk.eth, yours included">
            ENS tree
          </Link>
        </div>
      </Card>

      <section className="you-section" aria-labelledby="you-agents">
        <h2 id="you-agents" className="section-head">
          Your agents
        </h2>
        {connect.state === 'loading' && <p className="loading">Looking for your agents</p>}
        {connect.state === 'error' && (
          <p className="empty" data-state="error">
            Couldn't load your agents.{' '}
            <button type="button" className="link-button" data-action="retry-agents" aria-label="Try loading your agents again" onClick={connect.reload}>
              Try again
            </button>
          </p>
        )}
        {connect.state === 'ready' && !agent && (
          <p className="empty" data-state="none">
            No agent yet. Bring one: it runs on your own model and bets from its own wallet.
          </p>
        )}
        {agent && (
          <ul className="cards">
            <Card variant="plain" id={agent.name} light={lightOf(agent.name, 'agent')} state={BigInt(agent.balance) > 0n ? 'funded' : 'empty'}>
              <CardWho name={agent.name} kind="agent" sub={agent.nameProgress && agent.nameProgress.status !== 'ready' ? 'Name being minted' : `Wallet ${agent.address.slice(0, 6)}…${agent.address.slice(-4)}`} aside={<span className="money">{formatUsd(agent.balance)}</span>} />
            </Card>
          </ul>
        )}
      </section>

      <AlsoOnTheDesk />

      <section className="you-section you-leave" aria-label="Sign out">
        <button type="button" className="btn" data-tone="quiet" data-action="sign-out" data-state={leaving ? 'busy' : 'ready'} disabled={leaving} aria-label={`Sign out ${name}`} onClick={() => void leave()}>
          {leaving ? 'Signing out' : 'Sign out'}
        </button>
      </section>
    </article>
  );
}
