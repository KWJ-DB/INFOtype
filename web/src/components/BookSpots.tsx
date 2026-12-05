import { useRef, useState, type CSSProperties, type ReactNode } from 'react';

/**
 * 책 위치, as the student's own 개인석 in 3D: the white desk with its partitions and the shelf over it, and the locker
 * built into the desk. A book kept at the desk stands on the shelf; one kept in the locker slides out as its door swings
 * open; anything kept elsewhere (집, 학원, 가방 …) waits on a tag beside the desk. Packed books are gone from the scene.
 */
type Book = { name: string; location?: string; packed?: boolean };
const SPINES = ['#00aa73', '#3b6f5c', '#b98d4a', '#59c6a2', '#6f7c76', '#d26a4a'];
const CREAM = '#e9e2d0', GREEN = '#1d4033', DESK = '#ece4d1';

/** A solid box: six faces around its centre (w × h × d in px), positioned by x/y/z of its front-bottom-left corner. */
function Box({ w, h, d, x = 0, y = 0, z = 0, c = '#f2f2ef', cls = '', children, style }: { w: number; h: number; d: number; x?: number; y?: number; z?: number; c?: string; cls?: string; children?: ReactNode; style?: CSSProperties }) {
  const v = { ['--w' as string]: `${w}px`, ['--h' as string]: `${h}px`, ['--d' as string]: `${d}px`, ['--c' as string]: c, transform: `translate3d(${x}px, ${-y - h}px, ${z}px)`, ...style } as CSSProperties;
  return (
    <div className={`b3 ${cls}`} style={v}>
      <i className="b3__f is-front">{children}</i><i className="b3__f is-back" /><i className="b3__f is-left" /><i className="b3__f is-right" /><i className="b3__f is-top" /><i className="b3__f is-bottom" />
    </div>
  );
}

const where = (loc = '') => {
  const l = loc.trim();
  if (/사물함|락커|locker/i.test(l)) return 'locker';
  if (!l || /책상|자리|개인석|독서실|클래스룸|고정석/.test(l)) return 'desk';
  return 'other';
};

export function BookSpots({ books }: { books: Book[] }) {
  // turned by a finger: drag sideways to go around the desk, up and down to look from higher or lower
  const [view, setView] = useState<[number, number] | null>(null);
  const drag = useRef<{ x: number; y: number; rx: number; ry: number } | null>(null);
  const left = books.filter((b) => !b.packed);
  if (!left.length) return null;
  const desk = left.filter((b) => where(b.location) === 'desk').slice(0, 8);
  const locker = left.filter((b) => where(b.location) === 'locker').slice(0, 3);
  const others = left.filter((b) => where(b.location) === 'other');
  const places = [...new Set(others.map((b) => b.location!.trim()))].slice(0, 3);
  // 그린램프 싱글석 (만촌), in centimetres, as in the photos: ㄱ자 — the desk between two cream panels 140 high edged in
  // dark green, and at its left the tall locker turned 90°, its door (green outline, keypad near the front) facing the
  // aisle at the side; open shelves under the desk's left end; the green shelf fixed to the back panel below its top
  // with the light bar under it; the cream desk at 72 with a green front edge.
  const K = 1.3, W = 92, H = 140, T = 2.2, D = 66, LD = 44, LW = 50;
  const OX = -(W - LD) / 2, OZ = -D / 2;
  const B = (w: number, h: number, d: number, x: number, y: number, z: number, c: string, cls = '', children?: ReactNode) => (
    <Box w={w * K} h={h * K} d={d * K} x={(x + OX) * K} y={y * K} z={(z + OZ) * K} c={c} cls={cls}>{children}</Box>
  );
  const X0 = 0;
  const LX = -T - LD; // the locker's outer (door) side
  return (
    <figure className="bs" aria-label="책 위치">
      <div className="bs__view"
        onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, rx: view?.[0] ?? -16, ry: view?.[1] ?? 30 }; }}
        onPointerMove={(e) => { const d = drag.current; if (!d) return; setView([Math.max(-70, Math.min(-2, d.rx - (e.clientY - d.y) * 0.3)), d.ry + (e.clientX - d.x) * 0.4]); }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <div className={`bs__cam${view ? ' is-held' : ''}`} style={view ? { transform: `rotateX(${view[0]}deg) rotateY(${view[1]}deg) scale(.95)` } : undefined}>
          <i className="bs__floor" />
          {/* the locker, turned to the side: body flush with the desk's front, door on its outer side */}
          {B(LD, H, LW, LX, 0, D - LW, CREAM, 'is-locker-body')}
          {B(0.8, H - 6, LW, LX - 0.8, 6, D - LW, GREEN)}
          {B(0.8, 6, LW, LX - 0.8, 0, D - LW, GREEN)}
          {B(LD + 0.8, 0.6, 0.8, LX - 0.8, H, D - 0.8, GREEN)}
          {locker.length > 0 && B(0.3, H - 10, LW - 4, LX - 1.1, 8, D - LW + 2, '#0b0d0c')}
          <div className="bs__hinge" style={{ transform: `translate3d(${(OX + LX - 1) * K}px, ${-8 * K}px, ${(OZ + D - LW + 2) * K}px) rotateY(-90deg)` }}>
            <div className={`bs__swing${locker.length ? ' is-open' : ''}`}>
              <Box w={(LW - 4) * K} h={(H - 10) * K} d={1.2 * K} x={0} y={0} z={0} c={CREAM} cls="is-door"><i className="bs__keypad" /></Box>
            </div>
          </div>
          {/* left and right side panels, back panel; green edges */}
          {B(T, H, D, X0 - T, 0, 0, CREAM)}
          {B(T, H, D, X0 + W, 0, 0, CREAM)}
          {B(W, H, T, X0, 0, 0, CREAM)}
          {B(T + 0.5, H, 0.8, X0 - T - 0.25, 0, D, GREEN)}
          {B(T + 0.5, H, 0.8, X0 + W - 0.25, 0, D, GREEN)}
          {B(T + 0.5, 0.6, D + 0.8, X0 + W - 0.25, H, 0, GREEN)}
          {B(T + 0.5, 0.6, D - LW, X0 - T - 0.25, H, 0, GREEN)}
          {/* the green shelf on the back panel, below its top, and the light bar under it */}
          {B(W, 3, 30, X0, 108, T, GREEN, 'is-shelf')}
          {B(W * 0.62, 1.6, 4, X0 + W * 0.19, 106.4, T + 24, '#f4f7f2', 'is-lamp')}
          {B(5, 2, 4.4, X0 + W * 0.19 - 5, 106, T + 23.8, '#1b1e1c')}
          {B(5, 2, 4.4, X0 + W * 0.81, 106, T + 23.8, '#1b1e1c')}
          <i className="bs__glow" style={{ transform: `translate3d(${(OX + X0 + 6) * K}px, ${-(72 + 2.6) * K}px, ${(OZ + T + 1) * K}px)`, width: `${(W - 12) * K}px` }} />
          {/* the desk with its green front edge; open shelves under its left end */}
          {B(W, 2.6, D - 2, X0, 72, T, DESK, 'is-desk')}
          {B(W, 2.6, 0.6, X0, 72, D + T - 2, GREEN)}
          {B(T, 72, D - 8, X0 + 32, 0, T, CREAM)}
          {B(32, 2, D - 8, X0, 24, T, CREAM)}
          {B(32, 2, D - 8, X0, 48, T, CREAM)}
          {B(32, 0.6, 0.6, X0, 50, D - 6 + T, GREEN)}
          {B(32, 0.6, 0.6, X0, 26, D - 6 + T, GREEN)}
          {/* books kept at the desk stand at its back, under the light */}
          <div className="bs__row" style={{ transform: `translate3d(${(OX + X0 + 40) * K}px, ${-(72 + 2.6) * K}px, ${(OZ + T + 3) * K}px)` }}>
            {desk.map((b, i) => <i key={b.name} className="bs__spine" style={{ ['--c' as string]: SPINES[i % SPINES.length], ['--h' as string]: `${(24 + ((i * 7) % 8)) * K}px`, ['--i' as string]: i }} />)}
          </div>
          {/* the chair, pushed in: white frame, dark mesh back */}
          {B(42, 5, 40, X0 + 30, 44, D - 14, '#2a2d2c')}
          {B(3.5, 44, 3.5, X0 + 49, 0, D + 4, '#e9ebe8')}
          {B(40, 3, 3.5, X0 + 31, 0, D + 4, '#e9ebe8')}
          {B(3.5, 3, 40, X0 + 49, 0, D - 14, '#e9ebe8')}
          {B(40, 42, 3, X0 + 31, 52, D + 24, '#151716', 'is-mesh')}
          {B(43, 3, 4, X0 + 29.5, 93, D + 23.5, '#e9ebe8')}
          {locker.length > 0 && (
            <div className="bs__out" style={{ transform: `translate3d(${(OX + LX - 14) * K}px, ${-80 * K}px, ${(OZ + D - 28) * K}px)` }}>
              {locker.map((b, i) => <i key={b.name} style={{ ['--c' as string]: SPINES[(i + 2) % SPINES.length], ['--i' as string]: i }} />)}
            </div>
          )}
          {/* elsewhere: tags on the floor in front */}
          {places.map((p, i) => (
            <div key={p} className="bs__tag" style={{ transform: `translate3d(${(OX + X0 + W + 14) * K}px, -10px, ${(OZ + D + 20 + i * 26) * K}px)`, ['--i' as string]: i }}>
              <i /><span>{p}</span>
            </div>
          ))}
        </div>
      </div>
      <figcaption className="bs__legend">
        {desk.length > 0 && <span><b>책상</b>{desk.map((b) => b.name).join(' · ')}</span>}
        {locker.length > 0 && <span><b>사물함</b>{locker.map((b) => b.name).join(' · ')}</span>}
        {places.map((p) => <span key={p}><b>{p}</b>{others.filter((b) => b.location!.trim() === p).map((b) => b.name).join(' · ')}</span>)}
      </figcaption>
    </figure>
  );
}
