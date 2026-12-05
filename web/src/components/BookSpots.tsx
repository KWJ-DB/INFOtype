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
  // 그린램프 싱글석 (만촌), in centimetres, measured off the photo — ㄱ자:
  //   locker 150 high (tallest), two deep back to back, sticking out in front of the desk as far as the chair; its door
  //   faces the front like the desk (green outline, keypad top right, green plinth)
  //   back panel 135 high; the green shelf fixed to it with its top at 112 and the light bar under its front
  //   right side panel only 112 high (up to the shelf's top), green front edge
  //   desk at 72 with a green front edge, running from the locker; under its left end an open shelf (two boards)
  const K = 1.2, W = 104, T = 2.2, D = 66, LD = 46, OUT = 50;
  const HL = 150, HB = 135, HS = 112, HD = 72, SW = 38;
  const L = D + OUT;
  const OX = -(LD + W + T) / 2, OZ = -L / 2;
  const B = (w: number, h: number, d: number, x: number, y: number, z: number, c: string, cls = '', children?: ReactNode) => (
    <Box w={w * K} h={h * K} d={d * K} x={(x + OX) * K} y={y * K} z={(z + OZ) * K} c={c} cls={cls}>{children}</Box>
  );
  const X0 = LD; // the desk starts at the locker
  return (
    <figure className="bs" aria-label="책 위치">
      <div className="bs__view"
        onPointerDown={(e) => { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); drag.current = { x: e.clientX, y: e.clientY, rx: view?.[0] ?? -22, ry: view?.[1] ?? 42 }; }}
        onPointerMove={(e) => { const d = drag.current; if (!d) return; setView([Math.max(-70, Math.min(-2, d.rx - (e.clientY - d.y) * 0.3)), d.ry + (e.clientX - d.x) * 0.4]); }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <div className={`bs__cam${view ? ' is-held' : ''}`} style={view ? { transform: `rotateX(${view[0]}deg) rotateY(${view[1]}deg) scale(.9)` } : undefined}>
          <i className="bs__floor" />
          {/* the locker pair: cream body from the back of the desk to the chair's front, green edges */}
          {B(LD, HL, L, 0, 0, 0, CREAM, 'is-locker-body')}
          {B(LD / 2 + 0.2, HL, 0.4, LD / 2 - 0.1, 0, L / 2, '#d9d0bb')}
          {B(0.8, HL, 0.8, -0.4, 0, L - 0.4, GREEN)}
          {B(0.8, HL, 0.8, LD - 0.4, 0, L - 0.4, GREEN)}
          {B(LD + 0.8, 0.8, 0.8, -0.4, HL - 0.4, L - 0.4, GREEN)}
          {B(LD, 7, 0.8, 0, 0, L, GREEN)}
          {B(0.8, 0.8, L, -0.4, HL - 0.4, 0, GREEN)}
          {B(0.8, 0.8, L, LD - 0.4, HL - 0.4, 0, GREEN)}
          {locker.length > 0 && B(LD - 5, HL - 13, 0.3, 2.5, 9, L + 0.5, '#0b0d0c')}
          <div className="bs__hinge" style={{ transform: `translate3d(${(OX + 2.5) * K}px, ${-9 * K}px, ${(OZ + L + 0.9) * K}px)` }}>
            <div className={`bs__swing${locker.length ? ' is-open' : ''}`}>
              <Box w={(LD - 5) * K} h={(HL - 13) * K} d={1.2 * K} x={0} y={0} z={0} c={CREAM} cls="is-door"><i className="bs__keypad" /></Box>
            </div>
          </div>
          {/* back panel 135, right side panel 112, green edges */}
          {B(W, HB, T, X0, 0, 0, CREAM)}
          {B(W + 0.6, 0.6, T + 0.6, X0 - 0.3, HB, -0.3, GREEN)}
          {B(T, HS, D, X0 + W, 0, 0, CREAM)}
          {B(T + 0.5, HS, 0.8, X0 + W - 0.25, 0, D, GREEN)}
          {B(T + 0.5, 0.6, D + 0.8, X0 + W - 0.25, HS, 0, GREEN)}
          {/* the green shelf, its top level with the side panel, the light bar under its front */}
          {B(W, 3, 34, X0, HS - 3, T, GREEN, 'is-shelf')}
          {B(W * 0.5, 2, 5, X0 + W * 0.3, HS - 5, T + 27, '#f4f7f2', 'is-lamp')}
          {B(12, 2.4, 5.2, X0 + W * 0.3 - 12, HS - 5.4, T + 26.8, '#1b1e1c')}
          {B(6, 2.4, 5.2, X0 + W * 0.8, HS - 5.4, T + 26.8, '#1b1e1c')}
          <i className="bs__glow" style={{ transform: `translate3d(${(OX + X0 + 10) * K}px, ${-(HD + 2.6) * K}px, ${(OZ + T + 1) * K}px)`, width: `${(W - 20) * K}px` }} />
          {/* the desk with its green front edge; the open shelf under its left end */}
          {B(W, 2.6, D - 2, X0, HD, T, DESK, 'is-desk')}
          {B(W, 2.6, 0.7, X0, HD, D + T - 2, GREEN)}
          {B(T, HD, D - 4, X0 + SW, 0, T, CREAM)}
          {B(0.8, HD, 0.8, X0 + SW + T / 2 - 0.4, 0, D - 2 + T, GREEN)}
          {B(SW, 2, D - 4, X0, 0, T, CREAM)}
          {B(SW, 2, D - 4, X0, 34, T, CREAM)}
          {B(SW, 0.7, 0.7, X0, 34 + 1.3, D - 2 + T, GREEN)}
          {B(SW, 0.7, 0.7, X0, 1.3, D - 2 + T, GREEN)}
          {/* books kept at the desk stand at its back, under the light */}
          <div className="bs__row" style={{ transform: `translate3d(${(OX + X0 + 52) * K}px, ${-(HD + 2.6) * K}px, ${(OZ + T + 3) * K}px)` }}>
            {desk.map((b, i) => <i key={b.name} className="bs__spine" style={{ ['--c' as string]: SPINES[i % SPINES.length], ['--h' as string]: `${(24 + ((i * 7) % 8)) * K}px`, ['--i' as string]: i }} />)}
          </div>
          {/* the chair at the desk, beside the locker */}
          {B(44, 5, 42, X0 + 40, 46, D - 6, '#2a2d2c')}
          {B(3.5, 46, 3.5, X0 + 60, 0, D + 14, '#e9ebe8')}
          {B(42, 3, 3.5, X0 + 41, 0, D + 14, '#e9ebe8')}
          {B(3.5, 3, 42, X0 + 60, 0, D - 6, '#e9ebe8')}
          {B(42, 44, 3, X0 + 41, 54, D + 34, '#1b1d1c', 'is-mesh')}
          {B(45, 3, 4, X0 + 39.5, 97, D + 33.5, '#e9ebe8')}
          {locker.length > 0 && (
            <div className="bs__out" style={{ transform: `translate3d(${(OX + 6) * K}px, ${-84 * K}px, ${(OZ + L + 8) * K}px)` }}>
              {locker.map((b, i) => <i key={b.name} style={{ ['--c' as string]: SPINES[(i + 2) % SPINES.length], ['--i' as string]: i }} />)}
            </div>
          )}
          {/* elsewhere: tags on the floor in front */}
          {places.map((p, i) => (
            <div key={p} className="bs__tag" style={{ transform: `translate3d(${(OX + X0 + W + 12) * K}px, -10px, ${(OZ + D + 20 + i * 26) * K}px)`, ['--i' as string]: i }}>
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
