// The price track and the tug of war (D81). Neutral ground; only the viewer's
// winning ground is lit (cyan), and only the side winning now is lit on the tug.

import type { CSSProperties } from 'react';
import type { TrackModel } from '../../lib/standing';

/**
 * The track under an offer: zones in money words, the line(s) under the bar, the live price above it.
 * `viewerSide`: which side is the viewer's (the taker's, unless the viewer made the offer).
 */
export function Track({ model, viewerSide, words, frozen, asset }: { model: TrackModel; viewerSide: 'offerer' | 'taker'; words: { offerer: string; taker: string }; frozen?: boolean; asset: string }) {
  const viewerAhead = model.offererAhead === null ? null : model.offererAhead === (viewerSide === 'offerer');
  return (
    <div
      className="track"
      role="img"
      data-state={viewerAhead === null ? 'even' : viewerAhead ? 'you' : 'house'}
      data-frozen={frozen ? '' : undefined}
      style={{ ['--x' as string]: `${((model.x ?? 0.5) * 100).toFixed(2)}%` } as CSSProperties}
      aria-label={`${asset} is at ${model.label}.${model.offererAhead === null ? '' : ` At this price ${viewerAhead ? 'you' : 'the other side'} would win.`}`}
    >
      <div className="track-bar">
        {model.zones.map((z, i) => {
          // Where the price marker sits inside this zone (0 its left edge, 1 its right); the word steps aside from it (v5.css).
          const from = model.zones.slice(0, i).reduce((sum, p) => sum + p.w, 0);
          const m = model.x === null || z.w <= 0 ? null : (model.x - from) / z.w;
          return (
            <span key={i} className={`zone ${z.side === viewerSide ? 'zone-you' : 'zone-house'}`} style={{ flex: `${Math.max(0.0001, z.w)} 0 0` }}>
              {z.w > 0.14 && (
                <span className="zone-word" data-marker={m === null ? undefined : m >= 0.5 ? 'right' : 'left'} style={m === null ? undefined : ({ ['--m' as string]: m.toFixed(3) } as CSSProperties)}>
                  {words[z.side]}
                </span>
              )}
            </span>
          );
        })}
      </div>
      {model.walls.map((w) => (
        <span key={w.text} className="wall" style={{ ['--x' as string]: `${(w.x * 100).toFixed(1)}%` } as CSSProperties}>
          {w.text}
        </span>
      ))}
      {model.x !== null && (
        <div className="track-now">
          <b>{frozen ? `last ${model.label}` : model.label}</b>
          <i />
        </div>
      )}
    </div>
  );
}

/** One neutral bar: the offerer's share from the left, the taker's from the right; the side winning now is lit. */
export function Tug({ share, state, big, label, you }: { share: number; state: 'a' | 'b' | 'even'; big?: boolean; label: string; /** The viewer's side, when they are in the bet: only that side lights cyan. */ you?: 'a' | 'b' | null }) {
  return (
    <div className={big ? 'tug tug-big' : 'tug'} data-state={state} data-you={you ?? undefined} role="img" aria-label={label} style={{ ['--share' as string]: share.toFixed(3) } as CSSProperties}>
      <i className="tug-a" />
      <i className="tug-head" />
    </div>
  );
}
