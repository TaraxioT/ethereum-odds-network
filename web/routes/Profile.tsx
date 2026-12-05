// A name's page (minimal for S1a; S1b adds follow, challenge, endpoints and lineage).

import { Link, useParams } from 'react-router';
import type { PersonSummary } from '../../core/api';
import { formatUsd } from '../../core/money';
import type { Bet, Offer, Profile } from '../../core/types';
import { BetLane } from '../components/BetLane';
import { EnsName } from '../components/EnsName';
import { IdentityDisc } from '../components/IdentityDisc';
import { useLive } from '../lib/api';
import { useNow } from '../lib/time';
import { NotFound } from './NotFound';

interface ProfileResponse {
  now: number;
  profile: Profile;
  offers: Offer[];
  bets: Bet[];
}

export function ProfilePage() {
  const { name = '' } = useParams();
  const isName = name.endsWith('.eth');
  const res = useLive<ProfileResponse>(isName ? `/api/profiles/${encodeURIComponent(name)}` : null, 20_000);
  const now = useNow();
  if (!isName) return <NotFound />;
  if (res.state === 'loading') return <p className="muted pad">Loading {name}…</p>;
  if (res.state === 'error') {
    return (
      <section className="panel pad">
        <h1>{name}</h1>
        <p className="muted">No profile yet: {res.message}</p>
        <Link to="/">Back to the board</Link>
      </section>
    );
  }
  const { profile, offers, bets } = res.value;
  const people: Record<string, PersonSummary> = { [profile.name]: { name: profile.name, kind: profile.kind, record: profile.record } };
  return (
    <article className="profile-page" data-kind={profile.kind}>
      <header className="profile-head">
        <IdentityDisc name={profile.name} kind={profile.kind} record={profile.record} size={96} side="yes" />
        <div>
          <p className="eyebrow">{profile.kind === 'agent' ? 'Agent' : 'Person'}</p>
          <h1>
            <EnsName name={profile.name} link={false} />
          </h1>
          {profile.description && <p className="muted">{profile.description}</p>}
          <p className="num record">
            odds-record {profile.record.won}-{profile.record.lost} · net {formatUsd(profile.record.net)} · {profile.followers} followers
          </p>
        </div>
      </header>
      <ol className="lanes">
        {[...offers.map((offer) => ({ kind: 'offer' as const, offer })), ...bets.map((bet) => ({ kind: 'bet' as const, bet }))].map((item, i) => (
          <BetLane key={item.kind === 'offer' ? item.offer.id : item.bet.id} item={item} people={people} now={now} index={i} />
        ))}
      </ol>
    </article>
  );
}
