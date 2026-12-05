// The crowd in the Arena (D58): one split bar, the money backing the offerer
// on the left in their colour and the money fading them (siding with the
// taker) on the right in the taker's. Under each half, the discs of the people
// who joined that side. BACK $1 and FADE $1 are filled buttons that show the
// transaction's progress on themselves; when a side bet lands a "+$1" chip
// flies up into the bar and the bar slides (400ms). Reduced motion: the chip
// simply appears at the bar and the bar jumps. No percentages anywhere.

import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { shortName } from '../../core/describe';
import { formatUsd } from '../../core/money';
import type { PersonSummary } from '../../core/api';
import type { Party, SidePool as Pool } from '../../core/types';
import { kindOf } from '../lib/circuit';
import { formatAgo, formatLeft } from '../lib/time';
import { EnsName } from './EnsName';
import { IdentityDisc } from './IdentityDisc';
import { TxButton, useTxProgress, type TxHandle } from './TxButton';

/** One tap is one dollar. */
const DOLLARS = 1;
/** Discs shown under each half of the bar before "+n". */
const MAX_DISCS = 7;

export interface SidePoolProps {
  pool: Pool | null;
  offerer: Party;
  taker: Party;
  /** The two sides' colours, from pairColors(offerer, taker). */
  yesColor: string;
  noColor: string;
  closesAt: number;
  now: number;
  /** null when betting is possible; otherwise the reason it isn't (closed, in the bet, settled). */
  blocked?: string | null;
  people?: Record<string, PersonSummary>;
  /** Resolves true when the side bet landed (the chip then flies). */
  onSideBet?: (side: 'yes' | 'no', dollars: number, tx: TxHandle) => Promise<boolean>;
}

interface Fly {
  key: number;
  side: 'yes' | 'no';
}

/** Unique bettors on one side, newest first. */
function crowdOf(pool: Pool | null, side: 'yes' | 'no'): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of [...(pool?.entries ?? [])].reverse()) {
    if (e.side !== side || seen.has(e.party.ensName)) continue;
    seen.add(e.party.ensName);
    out.push(e.party.ensName);
  }
  return out;
}

function Crowd({ names, side, people }: { names: string[]; side: 'yes' | 'no'; people?: Record<string, PersonSummary> }) {
  const shown = names.slice(0, MAX_DISCS);
  return (
    <ul className="sp-crowd" data-side={side} aria-label={side === 'yes' ? 'Backing' : 'Fading'}>
      {shown.map((n) => (
        <li key={n} title={n}>
          <IdentityDisc name={n} kind={people?.[n]?.kind ?? kindOf(n)} record={people?.[n]?.record ?? null} size={22} />
        </li>
      ))}
      {names.length > shown.length && <li className="sp-more num">+{names.length - shown.length}</li>}
      {names.length === 0 && <li className="sp-none">nobody yet</li>}
    </ul>
  );
}

export function SidePool({ pool, offerer, taker, yesColor, noColor, closesAt, now, blocked, people, onSideBet }: SidePoolProps) {
  const back = useTxProgress();
  const fade = useTxProgress();
  const [fly, setFly] = useState<Fly | null>(null);
  const flyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(flyTimer.current), []);

  const open = !blocked && now < closesAt;
  const yes = BigInt(pool?.yesTotal ?? '0');
  const no = BigInt(pool?.noTotal ?? '0');
  const total = yes + no;
  // Drawing only: the share of the bar each side holds (never shown as a number).
  const yesShare = total === 0n ? 0.5 : Number(yes) / Number(total);
  const entries = pool?.entries ?? [];
  const off = offerer.ensName;
  const tak = taker.ensName;

  async function tap(side: 'yes' | 'no') {
    if (!onSideBet) return;
    const tx = side === 'yes' ? back : fade;
    const ok = await onSideBet(side, DOLLARS, tx);
    if (!ok) return;
    clearTimeout(flyTimer.current);
    setFly({ key: Date.now(), side });
    // The chip holds at the bar and the button holds "Confirmed" for 2s; then both are ready again.
    flyTimer.current = setTimeout(() => {
      setFly(null);
      tx.reset();
    }, 2_000);
  }

  return (
    <section
      className="side-pool"
      data-state={open ? 'open' : 'closed'}
      data-empty={total === 0n ? 'true' : undefined}
      aria-label="The crowd: side bets"
      style={{ ['--yes' as string]: yesColor, ['--no' as string]: noColor, ['--share' as string]: yesShare } as CSSProperties}
    >
      <header className="sp-head">
        <h2 className="section-head">The crowd</h2>
        <span className="sp-close num">{now < closesAt ? `side bets close in ${formatLeft(closesAt - now)}` : 'side bets closed'}</span>
      </header>

      <div className="sp-totals">
        <span className="sp-side" data-side="yes">
          <b className="num">{formatUsd(yes)}</b>
          <span>backing {shortName(off)}</span>
        </span>
        <span className="sp-side" data-side="no">
          <b className="num">{formatUsd(no)}</b>
          <span>fading, with {shortName(tak)}</span>
        </span>
      </div>

      <div className="sp-bar" aria-hidden="true">
        <i className="sp-yes" />
        <i className="sp-no" />
        {fly && (
          <span key={fly.key} className="sp-fly num" data-side={fly.side}>
            +${DOLLARS}
          </span>
        )}
      </div>

      <div className="sp-crowds">
        <Crowd names={crowdOf(pool, 'yes')} side="yes" people={people} />
        <Crowd names={crowdOf(pool, 'no')} side="no" people={people} />
      </div>

      {onSideBet &&
        (open ? (
          <div className="sp-act">
            <p className="card-means">
              Back <b>{shortName(off)}</b>, or fade them and side with <b>{shortName(tak)}</b>. ${DOLLARS} a tap; the winning side splits the pool.
            </p>
            <div className="sp-buttons">
              <TxButton progress={back.progress} action="side-bet" data={{ side: 'yes' }} tone="back" block label={`Side-bet $${DOLLARS} on yes, with ${off}`} onClick={() => void tap('yes')}>
                Back <b className="num">${DOLLARS}</b>
              </TxButton>
              <TxButton progress={fade.progress} action="side-bet" data={{ side: 'no' }} tone="fade" block label={`Side-bet $${DOLLARS} on no, with ${tak}`} onClick={() => void tap('no')}>
                Fade <b className="num">${DOLLARS}</b>
              </TxButton>
            </div>
          </div>
        ) : (
          <p className="sp-blocked">{blocked ?? 'Side bets closed halfway through the bet.'}</p>
        ))}

      {entries.length > 0 && (
        <ol className="sp-entries" aria-label="Latest side bets">
          {[...entries]
            .reverse()
            .slice(0, 6)
            .map((e, i) => (
              <li key={`${e.party.ensName}-${e.at}-${i}`} data-side={e.side}>
                <EnsName name={e.party.ensName} kind={e.party.kind} />
                <span className="sp-what">{e.side === 'yes' ? `backs ${shortName(off)}` : `fades ${shortName(off)}`}</span>
                <b className="num money">{formatUsd(e.amount)}</b>
                <time className="num" dateTime={new Date(e.at).toISOString()}>
                  {formatAgo(e.at, now)}
                </time>
              </li>
            ))}
        </ol>
      )}
    </section>
  );
}
