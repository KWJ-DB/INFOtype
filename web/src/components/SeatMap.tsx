/**
 * 클래스룸1 싱글석 배치표 (그린램프 만촌, from its own seat chart): C.S01–C.S47 in five blocks of back-to-back desks,
 * the entrance on the left. The student's seat is lit; with `way` the walk from the entrance (or out to it) is drawn
 * and a dot walks it. Seats rise in from the student's one outwards.
 */
type Cell = { n: number; x: number; y: number };
const COLS = [210, 337, 465, 592, 720, 847];
const CW = 127, CH = 148;
const row = (y: number, nums: (number | null)[]) => nums.map((n, i) => (n == null ? null : { n, x: COLS[i], y })).filter(Boolean) as Cell[];
const CELLS: Cell[] = [
  ...row(390, [null, null, null, null, 47, 46]), ...row(540, [null, null, null, null, 45, 44]),
  ...row(767, [43, 42, 41, 40, 39, 38]), ...row(915, [37, 36, 35, 34, 33, 32]),
  ...row(1143, [null, null, 31, 30, 29, 28]), ...row(1292, [null, null, 27, 26, 25, 24]),
  ...row(1520, [23, 22, 21, 20, 19, 18]), ...row(1668, [17, 16, 15, 14, 13, 12]),
  ...row(1897, [11, 10, 9, 8, 7, 6]), ...row(2046, [null, 5, 4, 3, 2, 1]),
];
// each block's two rows sit back to back: the upper row faces up, the lower faces down (where the chair is)
const FACE_DOWN = new Set([540, 915, 1292, 1668, 2046]);
const AISLE_X = 166;
const ENTRY = [150, 655] as const;
const label = (n: number) => `C.S${String(n).padStart(2, '0')}`;

/** the walk from the entrance to a seat: along the wall, along the aisle in front of its row, up to the chair */
function walkTo(c: Cell): [number, number][] {
  const down = FACE_DOWN.has(c.y);
  const ay = down ? c.y + CH + 34 : c.y - 34; // the aisle the chair is in
  const cx = c.x + CW / 2;
  return [[ENTRY[0], ENTRY[1]], [AISLE_X, ENTRY[1]], [AISLE_X, ay], [cx, ay], [cx, down ? c.y + CH - 24 : c.y + 24]];
}

/** 클래스룸1 싱글석 (C.S00) only: other rooms have no chart here */
export const hasSeatChart = (seat?: string | null) => /^C\.?S\.?\s*\d+/i.test(String(seat ?? '').trim());

export function SeatMap({ mine, lit, way = 'none', landscape = false, tilt = false }: { mine: string; lit?: string; way?: 'in' | 'out' | 'none'; landscape?: boolean; tilt?: boolean }) {
  const n = Number(/(\d+)/.exec(mine)?.[1] ?? 5);
  const me = CELLS.find((c) => c.n === n) ?? CELLS.find((c) => c.n === 5)!;
  const litN = lit ? Number(/C\.?S\.?(\d+)/i.exec(lit)?.[1] ?? 0) : 0;
  const pts = walkTo(me);
  const path = (way === 'out' ? [...pts].reverse() : pts).map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const mx = me.x + CW / 2, my = me.y + CH / 2;
  const far = Math.max(...CELLS.map((c) => Math.hypot(c.x - me.x, c.y - me.y)));
  const g = landscape ? 'rotate(-90 590 1292)' : undefined;
  return (
    <figure className={`sm${landscape ? ' is-wide' : ''}${tilt ? ' is-tilt' : ''}`} aria-label={`클래스룸1 싱글석 ${label(me.n)}`}>
      <div className="sm__stage">
        <svg viewBox={landscape ? '-420 800 2020 990' : '100 290 990 2010'} className="sm__svg">
          <g transform={g}>
            <path className="sm__room" d="M410 310 H1058 V2276 H126 V575 H410 Z" />
            <rect className="sm__door" x="122" y="605" width="52" height="100" rx="4" />
            {CELLS.map((c) => {
              const isMe = c.n === me.n, isLit = c.n === litN;
              const d = Math.hypot(c.x - me.x, c.y - me.y) / far;
              return (
                <g key={c.n} className={`sm__seat${isMe ? ' is-me' : ''}${isLit ? ' is-lit' : ''}`} style={{ ['--d' as string]: d }}>
                  <rect x={c.x + 3} y={c.y + 3} width={CW - 6} height={CH - 6} rx="8" />
                  <text x={c.x + CW / 2} y={c.y + CH / 2} transform={landscape ? `rotate(90 ${c.x + CW / 2} ${c.y + CH / 2})` : undefined}>{String(c.n).padStart(2, '0')}</text>
                </g>
              );
            })}
            {way !== 'none' && <>
              <path d={path} className="sm__trail" />
              <path d={path} className="sm__walk" pathLength={1} id={`sm-way-${way}`} />
              <circle r="15" className="sm__dot" opacity="0">
                <set attributeName="opacity" to="1" begin="1.6s" />
                <animateMotion dur="3s" begin="1.6s" repeatCount="indefinite"><mpath href={`#sm-way-${way}`} /></animateMotion>
              </circle>
            </>}
            <circle cx={mx} cy={my} r="58" className="sm__ring" />
          </g>
        </svg>
      </div>
      <figcaption className="sm__cap"><b className="num">{label(me.n)}</b><span>클래스룸1 싱글석</span></figcaption>
    </figure>
  );
}
