// Social actions shared by the pages: follow, reactions, share to X, and a
// copyable field. Each is a real button or link with an outcome label and a
// data-action, and reports through the one announcer.

import { useState } from 'react';
import { useNavigate } from 'react-router';
import type { FollowResponse, ReactResponse } from '../../core/api';
import { nameText } from '../lib/names';
import { ApiError, postJson } from '../lib/api';
import { signInHref, useSession } from '../lib/session';
import { announce } from './Announcer';

/** The stored keys stay the emoji (the API and the demo scenes use them); people see words (D69). */
export const REACTIONS = ['🔥', '👀', '😬', '🎯'] as const;
export const REACTION_WORD: Record<string, string> = { '🔥': 'Hot', '👀': 'Watching', '😬': 'Ouch', '🎯': 'Called it' };
const word = (r: string) => REACTION_WORD[r] ?? r;

/** `sample` (the design page) announces instead of calling the API. */
export function FollowButton({ name, following, onChange, sample }: { name: string; following: boolean; onChange?: (r: FollowResponse) => void; sample?: boolean }) {
  const { me } = useSession();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  if (me?.user?.ensName === name) return null;
  const label = following ? `Unfollow ${name}` : `Follow ${name}`;
  return (
    <button
      type="button"
      className="btn follow-button"
      data-action={following ? 'unfollow' : 'follow'}
      data-state={busy ? 'busy' : following ? 'following' : 'not-following'}
      data-tone={following ? 'quiet' : undefined}
      aria-pressed={following}
      aria-label={label}
      disabled={busy}
      onClick={async () => {
        if (sample) {
          announce(`Sample: ${label} (design page, nothing was sent).`);
          return;
        }
        if (!me?.user) {
          announce(`Sign in to follow ${name}.`, 'info');
          navigate(signInHref());
          return;
        }
        setBusy(true);
        try {
          const r = await postJson<FollowResponse>(`/api/profiles/${encodeURIComponent(name)}/${following ? 'unfollow' : 'follow'}`, {});
          announce(r.following ? `Following ${name}. Their bets now show under "Following" on the board.` : `Unfollowed ${name}.`);
          onChange?.(r);
        } catch (err) {
          announce(`Not changed: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
        } finally {
          setBusy(false);
        }
      }}
    >
      {following ? 'Following' : 'Follow'}
    </button>
  );
}

export function Reactions({ betId, counts, mine, onChange, sample }: { betId: string; counts: Record<string, number>; mine: string[]; onChange?: () => void; sample?: boolean }) {
  const { me } = useSession();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <div className="react-row" role="group" aria-label="React to this bet">
      {REACTIONS.map((r) => {
        const pressed = mine.includes(r);
        const n = counts[r] ?? 0;
        return (
          <button
            key={r}
            type="button"
            className="react"
            data-action="react"
            data-emoji={r}
            data-state={pressed ? 'reacted' : 'idle'}
            aria-pressed={pressed}
            disabled={busy !== null || pressed}
            aria-label={pressed ? `You reacted ${word(r)} (${n})` : `React ${word(r)} to this bet (${n} so far)`}
            onClick={async () => {
              if (sample) {
                announce(`Sample: reacted ${word(r).toUpperCase()} (design page, nothing was sent).`);
                return;
              }
              if (!me?.user) {
                announce('Sign in to react.', 'info');
                navigate(signInHref());
                return;
              }
              setBusy(r);
              try {
                const res = await postJson<ReactResponse>(`/api/bets/${encodeURIComponent(betId)}/react`, { emoji: r });
                announce(`Reacted ${word(r).toUpperCase()} to ${betId}. ${res.reactions[r] ?? 1} so far.`);
                onChange?.();
              } catch (err) {
                announce(`No reaction: ${err instanceof ApiError ? err.message : String(err)}`, 'error');
              } finally {
                setBusy(null);
              }
            }}
          >
            <span className="react-word" aria-hidden="true">
              {word(r)}
            </span>
            <span className="num">{n}</span>
          </button>
        );
      })}
    </div>
  );
}

/** An X post intent: text plus the link. No generated images. */
export function shareHref(text: string, url: string): string {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
}

export function ShareToX({ text, url, label }: { text: string; url: string; label?: string }) {
  return (
    <a
      className="btn share-x"
      href={shareHref(text, url)}
      target="_blank"
      rel="noreferrer"
      data-action="share"
      aria-label={label ?? `Share to X: ${text}`}
      onClick={() => announce('Opened a post to X with this bet and its link.', 'info')}
    >
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="currentColor" d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.77L17.75 3Zm-1.08 16.17h1.7L7.4 4.74H5.58l11.09 14.43Z" />
      </svg>
      Share to X
    </a>
  );
}

/** The share line for a bet, from the viewer's side when they're in it. Money only. */
export function shareText(a: { viewer: string | null; offerer: string; taker: string; claim: string; other: string; when: string; offererStake: string; takerStake: string; pot: string }): string {
  if (a.viewer === a.taker) return `I'm betting ${a.other} ${a.when}: stake ${a.takerStake} to win ${a.pot} vs ${a.offerer}`;
  if (a.viewer === a.offerer) return `I'm betting ${a.claim} ${a.when}: stake ${a.offererStake} to win ${a.pot} vs ${a.taker}`;
  return `${nameText(a.offerer)} vs ${nameText(a.taker)}: ${a.claim} ${a.when}? Pick a side`;
}

export function CopyField({ value, label, action, display }: { value: string; label: string; action: string; display?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy-field" data-state={copied ? 'copied' : 'idle'}>
      <code className="num">{display ?? value}</code>
      <button
        type="button"
        className="btn copy-btn"
        data-action={action}
        aria-label={`Copy ${label}`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            announce(`Copied ${label}.`);
            setTimeout(() => setCopied(false), 2_000);
          } catch {
            announce(`Couldn't copy; select the text instead.`, 'error');
          }
        }}
      >
        {copied ? 'Copied ✓' : 'Copy'}
      </button>
    </div>
  );
}
