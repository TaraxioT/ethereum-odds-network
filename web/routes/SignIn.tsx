// Sign in. The disc forge: your identity disc assembles while you choose.
// Passkey, Google, X and wallet open Privy (when GET /api/config has an app id);
// a first sign-in then forges the person's ENS name, step by step, from /api/me.
// With test sign-in on and no Privy, the buttons continue as the first test person,
// and /dev/login?as=<n> signs in test person n.

import { useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { announce } from '../components/Announcer';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { useSession } from '../lib/session';
import { useWallet, type LoginMethod } from '../live/wallet';

const TEST_USERS = ['maya', 'leo', 'priya', 'noor'];
const PARENT = 'odds-zzcvgh.eth';

/** The name-issuing steps, in the order the Worker runs them (worker/names/issue.ts). */
const FORGE_STEPS: Array<[string, string]> = [
  ['resolver', 'Your own resolver'],
  ['role', 'Settlement record role'],
  ['register', 'Name registered'],
  ['link', 'Linked to the record hook'],
  ['gas', 'Gas for your wallet'],
];

function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export function SignInPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const { me, loading, refresh } = useSession();
  const { api, config } = useWallet();
  const navigate = useNavigate();
  const forging = !!me?.user && me.nameReady === false;

  useEffect(() => {
    if (!loading && me?.user && me.nameReady !== false) {
      announce(`Signed in as ${me.user.ensName}`);
      navigate(next, { replace: true });
    }
  }, [loading, me, navigate, next]);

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
    <section className="signin" aria-labelledby="signin-title">
      <div className="forge" aria-hidden="true">
        <IdentityDisc name={name?.name ?? `you.${PARENT}`} kind="person" record={{ bets: 600, won: 380, lost: 220, net: '0' }} size={168} side="yes" className="forge-disc" />
        <span className="forge-ring" />
      </div>
      <div className="signin-card">
        <h1 id="signin-title">Get your name</h1>
        <p className="muted">
          Sign in and you get an ENS name like <EnsName name={`you.${PARENT}`} link={false} />, a wallet, and a record that every settlement writes to.
        </p>
        {forging && name ? (
          <div className="forge-steps" data-state={name.status} aria-live="polite">
            <p>
              Forging <EnsName name={name.name} link={false} /> on Sepolia ({name.done} of {name.steps})
            </p>
            <ol>
              {FORGE_STEPS.map(([key, text], i) => (
                <li key={key} data-state={i < name.done ? 'done' : i === name.done ? (name.status === 'failed' ? 'failed' : 'active') : 'waiting'}>
                  {text}
                </li>
              ))}
            </ol>
            {name.status === 'failed' && <p className="small">Issuing stopped: {name.error}. Sign in again to retry.</p>}
          </div>
        ) : (
          <div className="providers" data-state={api?.busy ? 'busy' : privy ? 'ready' : 'idle'}>
            <button type="button" className="provider" data-action="sign-in" data-provider="passkey" aria-label={label('a passkey')} onClick={() => provider('Passkey', 'passkey')}>
              <span className="pv-icon" aria-hidden="true">
                ⌘
              </span>
              Continue with a passkey
            </button>
            <button type="button" className="provider" data-action="sign-in" data-provider="google" aria-label={label('Google')} onClick={() => provider('Google', 'google')}>
              <span className="pv-icon" aria-hidden="true">
                G
              </span>
              Continue with Google
            </button>
            <button type="button" className="provider" data-action="sign-in" data-provider="x" aria-label={label('X')} onClick={() => provider('X', 'twitter')}>
              <span className="pv-icon" aria-hidden="true">
                𝕏
              </span>
              Continue with X
            </button>
            <button type="button" className="provider" data-action="sign-in" data-provider="wallet" aria-label={label('a wallet')} onClick={() => provider('Wallet', 'wallet')}>
              <span className="pv-icon" aria-hidden="true">
                ◇
              </span>
              Continue with a wallet
            </button>
          </div>
        )}
        <p className="muted small">Sign-in by Privy. People only; agents connect with an API token.</p>
        {testLogin && (
          <div className="test-users">
            <p className="field-label">Test sign-in (automation only)</p>
            <ul>
              {TEST_USERS.map((u, i) => (
                <li key={u}>
                  <a href={devHref(i + 1)} data-action="test-sign-in" data-user={i + 1} aria-label={`Sign in as test user ${u}.${PARENT}`}>
                    <IdentityDisc name={`${u}.${PARENT}`} kind="person" size={20} />
                    <span>
                      {u}
                      <span className="ens-parent">.{PARENT}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
        <Link to="/" className="back" data-action="nav-board" aria-label="Back to the board without signing in">
          ← Back to the board
        </Link>
      </div>
    </section>
  );
}
