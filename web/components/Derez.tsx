// Derez: a disc breaks into grid squares that drop to the floor. Used for the
// loser of a settled bet and for a pruned agent. The squares end lying on the
// floor line; under reduced motion that end state is drawn straight away.

import type { CSSProperties } from 'react';

export function Derez({ size, color, className, kind }: { size: number; color: string; className?: string; kind?: string }) {
  const n = size >= 96 ? 10 : size >= 48 ? 7 : 5;
  const cell = size / n;
  const c = size / 2;
  const r = size / 2 - cell * 0.4;
  const cells: Array<{ x: number; y: number; k: number }> = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x = i * cell + cell / 2;
      const y = j * cell + cell / 2;
      const d = Math.hypot(x - c, y - c);
      // A ring of cells (the rim) plus the core, like the disc itself.
      if (d <= r && (d >= r - cell * 1.1 || d <= cell * 0.9)) cells.push({ x, y, k: (i * 7 + j * 13) % 11 });
    }
  }
  return (
    <svg
      className={`derez ${className ?? ''}`}
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      aria-hidden="true"
      data-mark="lost"
      data-kind={kind}
      style={{ ['--c' as string]: color } as CSSProperties}
    >
      {cells.map(({ x, y, k }, i) => {
        const g = cell * 0.78;
        // Where it lands: on the floor line, spread sideways from where it was.
        const dx = (x - c) * 0.35 + (k - 5) * cell * 0.15;
        const dy = size - cell * 0.6 - y - (k % 3) * cell * 0.5;
        return (
          <rect
            key={i}
            className="derez-cell"
            x={x - g / 2}
            y={y - g / 2}
            width={g}
            height={g}
            fill="var(--c)"
            style={{ ['--dx' as string]: `${dx.toFixed(1)}px`, ['--dy' as string]: `${dy.toFixed(1)}px`, ['--k' as string]: k } as CSSProperties}
          />
        );
      })}
    </svg>
  );
}
