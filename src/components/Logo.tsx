interface LogoProps {
  size?: number;
  className?: string;
}

interface Cell {
  points: string;
  magenta: boolean;
}

function faceCells(ox: number, oy: number, ux: number, uy: number, vx: number, vy: number): Cell[] {
  const cells: Cell[] = [];
  for (let j = 0; j < 2; j += 1) {
    for (let i = 0; i < 2; i += 1) {
      const a = i / 2;
      const b = (i + 1) / 2;
      const c = j / 2;
      const d = (j + 1) / 2;
      const p = (s: number, t: number) => `${(ox + ux * s + vx * t).toFixed(2)},${(oy + uy * s + vy * t).toFixed(2)}`;
      cells.push({
        points: `${p(a, c)} ${p(b, c)} ${p(b, d)} ${p(a, d)}`,
        magenta: (i + j) % 2 === 0,
      });
    }
  }
  return cells;
}

const CUBE_FACES: { cells: Cell[]; outline: string }[] = [
  {
    // top face
    cells: faceCells(12, 30, 36, -20, 36, 20),
    outline: '12,30 48,10 84,30 48,50',
  },
  {
    // left face
    cells: faceCells(12, 30, 36, 20, 0, 40),
    outline: '12,30 48,50 48,90 12,70',
  },
  {
    // right face
    cells: faceCells(48, 50, 36, -20, 0, 40),
    outline: '48,50 84,30 84,70 48,90',
  },
];

/** Isometric "missing texture" cube: the main brand mark. */
export function BrandMark({ size = 96, className = '' }: LogoProps) {
  return (
    <svg
      className={`brand-mark ${className}`}
      width={size}
      height={size}
      viewBox="0 0 96 96"
      role="img"
      aria-label="KostylShare"
    >
      <rect width="96" height="96" rx="16" fill="var(--canvas)" />
      {CUBE_FACES.map((face, faceIndex) => (
        <g key={faceIndex}>
          {face.cells.map((cell, cellIndex) => (
            <polygon
              key={cellIndex}
              points={cell.points}
              fill={cell.magenta ? 'var(--primary)' : 'var(--checker-black)'}
            />
          ))}
          <polygon
            points={face.outline}
            fill="none"
            stroke="var(--ink)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </g>
      ))}
    </svg>
  );
}

/** Mini mark for small slots (< 40dp): flat 2x2 checker tile. */
export function MiniMark({ size = 28, className = '' }: LogoProps) {
  return (
    <svg
      className={`brand-mark mini-mark ${className}`}
      width={size}
      height={size}
      viewBox="0 0 96 96"
      role="img"
      aria-label="KostylShare"
    >
      <rect x="2" y="2" width="92" height="92" rx="14" fill="var(--checker-black)" />
      <path d="M2 16a14 14 0 0 1 14-14h32v46H2V16Z" fill="var(--primary)" />
      <path d="M48 48h46v32a14 14 0 0 1-14 14H48V48Z" fill="var(--primary)" />
      <rect x="2" y="2" width="92" height="92" rx="14" fill="none" stroke="var(--ink)" strokeWidth="3" />
    </svg>
  );
}

export function Logo({ size = 36, className = '' }: LogoProps) {
  if (size < 40) return <MiniMark size={size} className={className} />;
  return <BrandMark size={size} className={className} />;
}

/** Missing texture tile: 2x2 checker, magenta at top-left and bottom-right. */
export function MissingTextureTile({
  size = 48,
  animated = false,
  className = '',
}: {
  size?: number;
  animated?: boolean;
  className?: string;
}) {
  const rx = size <= 24 ? 4 : 8;
  return (
    <svg
      className={`missing-tile${animated ? ' is-animated' : ''}${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      role={animated ? 'status' : 'presentation'}
      aria-label={animated ? 'Загружаем' : undefined}
      aria-hidden={animated ? undefined : 'true'}
    >
      <rect width="48" height="48" rx={rx} fill="var(--checker-black)" />
      <g className="tile-phase tile-phase-a">
        <rect x="0" y="0" width="24" height="24" fill="var(--checker-magenta)" />
        <rect x="24" y="24" width="24" height="24" fill="var(--checker-magenta)" />
      </g>
      <g className="tile-phase tile-phase-b">
        <rect x="24" y="0" width="24" height="24" fill="var(--checker-magenta)" />
        <rect x="0" y="24" width="24" height="24" fill="var(--checker-magenta)" />
      </g>
    </svg>
  );
}
