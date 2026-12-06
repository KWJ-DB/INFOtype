/**
 * 그린스퀘어 자유석 배치표 (그린램프 만촌, from its own kiosk seat chart): G01–G99. A row along the top (G86–G94),
 * single columns and back-to-back pairs in the middle, the window row along the bottom (G01–G14) and a short column
 * on the right (G95–G99). The student's seat is lit; with `way` the walk from the door (top right) is drawn.
 */
type Cell = { n: number; x: number; y: number };
const W = 62, H = 42;
const ROW = (i: number) => 150 + i * 50;
const col = (x: number, nums: (number | null)[]) => nums.flatMap((n, i) => (n == null ? [] : [{ n, x, y: ROW(i) }]));
const CELLS: Cell[] = [
  ...[86, 87, 88, 89, 90, 91, 92].map((n, i) => ({ n, x: 40 + i * 82, y: 40 })),
  { n: 93, x: 640, y: 40 }, { n: 94, x: 722, y: 40 },
  ...col(60, [22, 21, 20, 19, 18, 17, 16, 15]),
  ...col(160, [30, 29, 28, 27, 26, 25, 24, 23]),
  ...col(260, [38, 37, 36, 35, 34, 33, 32, 31]),
  ...col(360, [46, 45, 44, 43, 42, 41, 40, 39]), ...col(424, [53, null, 52, 51, 50, 49, 48, 47]),
  ...col(520, [61, 60, 59, 58, 57, 56, 55, 54]), ...col(584, [69, 68, 67, 66, 65, 64, 63, 62]),
  ...col(680, [77, 76, 75, 74, 73, 72, 71, 70]), ...col(744, [85, 84, 83, 82, 81, 80, 79, 78]),
  ...[99, 98, 97, 96, 95].map((n, i) => ({ n, x: 850, y: 250 + i * 62 })),
  ...[1, 2, 3, 4, 5, 6, 7].map((n, i) => ({ n, x: 70 + i * 64, y: 600 })),
  ...[8, 9, 10, 11, 12, 13, 14].map((n, i) => ({ n, x: 530 + i * 64, y: 600 })),
];
const DOOR = [905, 112] as const;
const label = (n: number) => `G${String(n).padStart(2, '0')}`;

/** the walk from the door: along the hall under the top row, down the aisle beside the seat, to it */
function walkTo(c: Cell): [number, number][] {
  const cx = c.x + W / 2, cy = c.y + H / 2;
  if (c.y === 40) return [[DOOR[0], DOOR[1]], [cx, DOOR[1]], [cx, c.y + H]];
  if (c.y === 600) return [[DOOR[0], DOOR[1]], [940, DOOR[1]], [940, 570], [cx, 570], [cx, c.y]];
  // the aisle on the free side: right of a single column or of a pair's right seat, left of a pair's left seat
  const pairLeft = [360, 520, 680].includes(c.x);
  const ax = c.x === 850 ? c.x - 18 : pairLeft ? c.x - 18 : c.x + W + 18;
  return [[DOOR[0], DOOR[1]], [ax, DOOR[1]], [ax, cy], [pairLeft || c.x === 850 ? c.x : c.x + W, cy]];
}

export const isSquareSeat = (seat?: string | null) => /^G\s?\d+/i.test(String(seat ?? '').trim());

export function SquareMap({ mine, way = 'none' }: { mine: string; way?: 'in' | 'out' | 'none' }) {
  const n = Number(/(\d+)/.exec(mine)?.[1] ?? 1);
  const me = CELLS.find((c) => c.n === n) ?? CELLS[0];
  const pts = walkTo(me);
  const path = (way === 'out' ? [...pts].reverse() : pts).map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const far = Math.max(...CELLS.map((c) => Math.hypot(c.x - me.x, c.y - me.y)));
  return (
    <figure className="sm is-wide is-square" aria-label={`그린스퀘어 ${label(me.n)}`}>
      <div className="sm__stage">
        <svg viewBox="0 0 1000 680" className="sm__svg">
          <rect className="sm__room" x="10" y="10" width="980" height="660" rx="14" />
          <path className="sm__door" d="M960 70 A70 70 0 0 1 890 140 L960 140 Z" />
          {CELLS.map((c) => {
            const isMe = c.n === me.n;
            return (
              <g key={c.n} className={`sm__seat${isMe ? ' is-me' : ''}`} style={{ ['--d' as string]: Math.hypot(c.x - me.x, c.y - me.y) / far }}>
                <rect x={c.x + 2} y={c.y + 2} width={W - 4} height={H - 4} rx="6" />
                <text x={c.x + W / 2} y={c.y + H / 2} style={{ fontSize: 20 }}>{label(c.n)}</text>
              </g>
            );
          })}
          {way !== 'none' && <>
            <path d={path} className="sm__trail" />
            <path d={path} className="sm__walk" pathLength={1} id={`sq-way-${way}`} />
            <circle r="9" className="sm__dot" opacity="0">
              <set attributeName="opacity" to="1" begin="1.6s" />
              <animateMotion dur="3s" begin="1.6s" repeatCount="indefinite"><mpath href={`#sq-way-${way}`} /></animateMotion>
            </circle>
          </>}
          <circle cx={me.x + W / 2} cy={me.y + H / 2} r="40" className="sm__ring" />
        </svg>
      </div>
      <figcaption className="sm__cap"><b className="num">{label(me.n)}</b><span>그린스퀘어 자유석</span></figcaption>
    </figure>
  );
}
