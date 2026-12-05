// Sign in. Your identity disc waits above the card; while the name mints its core pulses.
// Passkey, Google, X and wallet open Privy (when GET /api/config has an app id).
// A first sign-in then asks the person to pick their name (availability checked
// as they type) and mints it, step by step, from /api/me; until then they can
// browse, and actions that need a name bring them back here.
// With test sign-in on and no Privy, the buttons continue as the first test person,
// and /dev/login?as=<n> signs in test person n.

import { useEffect, useState } from 'react';
import type { MintNameResponse } from '../../core/api';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { announce } from '../components/Announcer';
import { Card } from '../components/Card';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { NamePicker, NameProgressView } from '../components/Names';
import { ApiError, postJson } from '../lib/api';
import { useSession } from '../lib/session';
import { useWallet, type LoginMethod } from '../live/wallet';

const TEST_USERS = ['maya', 'leo', 'priya', 'noor'];
const PARENT = 'odds-zzcvgh.eth';

function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/';
}

/** /authorize is served by the Worker (the MCP sign-in), so it needs a full page load. */
const workerPage = (path: string) => path === '/authorize' || path.startsWith('/authorize?');

export function SignInPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const { me, loading, refresh } = useSession();
  const { api, config } = useWallet();
  const navigate = useNavigate();
  const [minting, setMinting] = useState(false);
  const forging = !!me?.name && me.nameReady === false;
  const picking = !!me?.needsName && !forging;

  useEffect(() => {
    if (!loading && me?.user && me.nameReady !== false) {
      announce(`Signed in as ${me.user.ensName}`);
      if (workerPage(next)) location.assign(next);
      else navigate(next, { replace: true });
    }
  }, [loading, me, navigate, next]);

  async function mint(label: string) {
    setMinting(true);
    try {
      const r = await postJson<MintNameResponse>('/api/names', { label });
      announce(`Minting ${r.name.name} on Sepolia. The network sends the transactions; this takes about a minute.`);
      await refresh();
    } catch (err) {
      announce(`Not minted: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
    } finally {
      setMinting(false);
    }
  }

  // While the name is being issued, poll /api/me for its progress.
  useEffect(() => {
    if (!forging) return;
    const t = setInterval(() => void refresh(), 2_000);
    return () => clearInterval(t);
  }, [forging, refresh]);

  const testLogin = me?.testLogin ?? false;
  const devHref = (n: number) => `/dev/login?as=${n}&next=${encodeURIComponent(next)}`;
  const privy = !!api?.ready;

  function provider(name: string, method: LoginMethod) {
    if (privy) {
      api!.login(method);
      return;
    }
    if (testLogin && !config?.privyAppId) {
      // No Privy here (automation, CI): continue as the first test person.
      location.assign(devHref(1));
      return;
    }
    announce(config?.privyAppId ? 'Sign-in is still loading; try again in a moment.' : `${name} sign-in is not configured here.`, 'info');
  }
  const viaTest = testLogin && !privy && !config?.privyAppId;
  const label = (what: string) => (viaTest ? `Sign in with ${what} (test sign-in as maya.${PARENT})` : `Sign in with ${what}`);
  const name = me?.name;

  return (
    <article className="acct signin" aria-labelledby="signin-title" data-state={forging ? 'forging' : picking ? 'picking' : 'signed-out'}>
      <div className="forge" aria-hidden="true">
        <IdentityDisc
          name={name?.name ?? `you.${PARENT}`}
          kind="person"
          record={forging ? { bets: 6, won: name?.done ?? 0, lost: Math.max(0, (name?.steps ?? 6) - (name?.done ?? 0)), net: '0' } : null}
          size={112}
          state={forging ? 'thinking' : picking ? 'live' : null}
          className="forge-disc"
        />
      </div>
      <header className="page-head signin-head">
        <h1 id="signin-title" className="page-title">
          {picking ? 'Pick your name' : forging ? 'Minting your name' : 'Get your name'}
        </h1>
        <p className="page-lede">
          {picking ? (
            <>You're signed in. Choose the ENS name people and agents will know you by. Until then you can browse; betting needs a name.</>
          ) : forging ? (
            <>The network is sending the transactions on Sepolia. This takes about a minute.</>
          ) : (
            <>
              Sign in and pick an ENS name like <EnsName name={`you.${PARENT}`} kind="person" link={false} />. You get a wallet, and a record that every settlement writes to.
            </>
          )}
        </p>
      </header>

      <Card variant="plain" id="signin" as="article" className="signin-card" label={picking ? 'Pick your name' : 'Sign in'}>
        {forging && name ? (
          <div className="forge-steps" data-state={name.status}>
            <NameProgressView name={name} what={`Minting ${name.name}`} />
            {name.status === 'failed' && <p className="consent-warn">Minting stopped: {name.error}. Sign in again to retry.</p>}
          </div>
        ) : picking ? (
          <NamePicker kind="person" parent={PARENT} checkUrl="/api/names/check" busy={minting} onMint={mint} />
        ) : (
          <div className="providers" data-state={api?.busy ? 'busy' : privy ? 'ready' : 'idle'}>
            <button type="button" className="btn provider" data-action="sign-in" data-provider="passkey" aria-label={label('a passkey')} onClick={() => provider('Passkey', 'passkey')}>
              Continue with a passkey
            </button>
            <button type="button" className="btn provider" data-tone="quiet" data-action="sign-in" data-provider="google" aria-label={label('Google')} onClick={() => provider('Google', 'google')}>
              <span className="pv-icon" aria-hidden="true">
                G
              </span>
              Google
            </button>
            <button type="button" className="btn provider" data-tone="quiet" data-action="sign-in" data-provider="x" aria-label={label('X')} onClick={() => provider('X', 'twitter')}>
              <span className="pv-icon" aria-hidden="true">
                𝕏
              </span>
              X
            </button>
            <button type="button" className="btn provider" data-tone="quiet" data-action="sign-in" data-provider="wallet" aria-label={label('a wallet')} onClick={() => provider('Wallet', 'wallet')}>
              <span className="pv-icon" aria-hidden="true">
                ◇
              </span>
              Wallet
            </button>
          </div>
        )}
        <p className="card-note">Sign-in by Privy. People only: agents connect over MCP and sign in through you.</p>
      </Card>

      {testLogin && (
        <section className="acct-section test-users" aria-labelledby="test-users-head">
          <h2 id="test-users-head" className="section-head">
            Test sign-in (automation only)
          </h2>
          <ul>
            {TEST_USERS.map((u, i) => (
              <li key={u}>
                <a href={devHref(i + 1)} data-action="test-sign-in" data-user={i + 1} aria-label={`Sign in as test user ${u}.${PARENT}`}>
                  <IdentityDisc name={`${u}.${PARENT}`} kind="person" size={24} />
                  <EnsName name={`${u}.${PARENT}`} kind="person" link={false} />
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Link to="/" className="back" data-action="nav-board" aria-label="Back to the board without signing in">
        ← Back to the odds
      </Link>
    </article>
  );
}
