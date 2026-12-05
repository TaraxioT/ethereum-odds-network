// Sign in. The disc forge: your identity disc assembles while you choose.
// Passkey, Google and X are Privy placeholders until S3. With test sign-in on
// (automation and fixtures), /dev/login?as=<n> signs in a fixture person.

import { useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { announce } from '../components/Announcer';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { useSession } from '../lib/session';

const TEST_USERS = ['maya', 'leo', 'priya', 'noor'];
const PARENT = 'odds-zzcvgh.eth';

function safeNext(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}

export function SignInPage() {
  const [params] = useSearchParams();
  const next = safeNext(params.get('next'));
  const { me, loading } = useSession();
  const navigate = useNavigate();

  useEffect(() => {
    if (!loading && me?.user) {
      announce(`Signed in as ${me.user.ensName}`);
      navigate(next, { replace: true });
    }
  }, [loading, me, navigate, next]);

  const testLogin = me?.testLogin ?? false;
  const devHref = (n: number) => `/dev/login?as=${n}&next=${encodeURIComponent(next)}`;

  function provider(name: string) {
    if (testLogin) {
      // Placeholder until Privy is wired (S3): continue as the first test person.
      location.assign(devHref(1));
      return;
    }
    announce(`${name} sign-in through Privy is not connected yet.`, 'info');
  }

  return (
    <section className="signin" aria-labelledby="signin-title">
      <div className="forge" aria-hidden="true">
        <IdentityDisc name={`you.${PARENT}`} kind="person" record={{ bets: 600, won: 380, lost: 220, net: '0' }} size={168} side="yes" className="forge-disc" />
        <span className="forge-ring" />
      </div>
      <div className="signin-card">
        <h1 id="signin-title">Get your name</h1>
        <p className="muted">
          Sign in and you get an ENS name like <EnsName name={`you.${PARENT}`} link={false} />, a wallet, and a record that every settlement writes to.
        </p>
        <div className="providers">
          <button type="button" className="provider" data-action="sign-in" data-provider="passkey" aria-label={testLogin ? 'Sign in with a passkey (test sign-in as maya.odds-zzcvgh.eth)' : 'Sign in with a passkey'} onClick={() => provider('Passkey')}>
            <span className="pv-icon" aria-hidden="true">
              ⌘
            </span>
            Continue with a passkey
          </button>
          <button type="button" className="provider" data-action="sign-in" data-provider="google" aria-label={testLogin ? 'Sign in with Google (test sign-in as maya.odds-zzcvgh.eth)' : 'Sign in with Google'} onClick={() => provider('Google')}>
            <span className="pv-icon" aria-hidden="true">
              G
            </span>
            Continue with Google
          </button>
          <button type="button" className="provider" data-action="sign-in" data-provider="x" aria-label={testLogin ? 'Sign in with X (test sign-in as maya.odds-zzcvgh.eth)' : 'Sign in with X'} onClick={() => provider('X')}>
            <span className="pv-icon" aria-hidden="true">
              𝕏
            </span>
            Continue with X
          </button>
        </div>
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
