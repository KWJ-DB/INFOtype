import type { CSSProperties, ReactNode } from 'react';

/**
 * 책 위치, as the student's own 개인석 in 3D: the white desk with its partitions and the shelf over it, and the locker
 * built into the desk. A book kept at the desk stands on the shelf; one kept in the locker slides out as its door swings
 * open; anything kept elsewhere (집, 학원, 가방 …) waits on a tag beside the desk. Packed books are gone from the scene.
 */
type Book = { name: string; location?: string; packed?: boolean };
const SPINES = ['#00aa73', '#3b6f5c', '#b98d4a', '#59c6a2', '#6f7c76', '#d26a4a'];
const CREAM = '#e9e1cc', GREEN = '#22402f', DESK = '#f4f1e6';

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
  const left = books.filter((b) => !b.packed);
  if (!left.length) return null;
  const desk = left.filter((b) => where(b.location) === 'desk').slice(0, 8);
  const locker = left.filter((b) => where(b.location) === 'locker').slice(0, 3);
  const others = left.filter((b) => where(b.location) === 'other');
  const places = [...new Set(others.map((b) => b.location!.trim()))].slice(0, 3);
  return (
    <figure className="bs" aria-label="책 위치">
      <div className="bs__view">
        <div className="bs__cam">
          {/* floor */}
          <i className="bs__floor" />
          {/* 만촌 클래스룸 개인석: cream panels edged in dark green, tall sides to the floor, a dark green shelf on top of the
              back panel with a light under it, a pale desk, and the tall locker with its keypad standing at the end */}
          {/* back panel, side panels down to the floor */}
          <Box w={240} h={130} d={6} x={-120} y={0} z={-90} c={CREAM} />
          <Box w={6} h={130} d={130} x={-126} y={0} z={-90} c={CREAM} />
          <Box w={6} h={130} d={130} x={120} y={0} z={-90} c={CREAM} />
          {/* dark green edges: the front of each side panel and along its top */}
          <Box w={7} h={134} d={4} x={-126.5} y={0} z={38} c={GREEN} />
          <Box w={7} h={134} d={4} x={119.5} y={0} z={38} c={GREEN} />
          <Box w={7} h={4} d={130} x={-126.5} y={130} z={-90} c={GREEN} />
          <Box w={7} h={4} d={130} x={119.5} y={130} z={-90} c={GREEN} />
          {/* the dark green top shelf over the back panel, the light under it */}
          <Box w={240} h={7} d={46} x={-120} y={124} z={-86} c={GREEN} />
          <Box w={210} h={3} d={8} x={-105} y={119} z={-52} c="#f4f7f2" cls="is-light" />
          <i className="bs__glow" style={{ transform: 'translate3d(-105px, -76px, -83px)' }} />
          {/* the desk; under it on the right an open cubby with a shelf */}
          <Box w={240} h={6} d={124} x={-120} y={70} z={-84} c={DESK} cls="is-desk" />
          <Box w={4} h={70} d={110} x={44} y={0} z={-84} c={CREAM} />
          <Box w={76} h={4} d={110} x={44} y={32} z={-84} c={CREAM} />
          {/* books kept at the desk stand at its back, under the light */}
          <div className="bs__row" style={{ transform: 'translate3d(-100px, -76px, -78px)' }}>
            {desk.map((b, i) => <i key={b.name} className="bs__spine" style={{ ['--c' as string]: SPINES[i % SPINES.length], ['--h' as string]: `${24 + ((i * 7) % 10)}px`, ['--i' as string]: i }} />)}
          </div>
          {/* the chair: white frame, black mesh back */}
          <Box w={56} h={6} d={52} x={-40} y={40} z={30} c="#2a2d2c" />
          <Box w={4} h={40} d={4} x={-14} y={0} z={52} c="#e9ebe8" />
          <Box w={48} h={4} d={4} x={-36} y={0} z={52} c="#e9ebe8" />
          <Box w={4} h={4} d={46} x={-14} y={0} z={30} c="#e9ebe8" />
          <Box w={54} h={58} d={5} x={-39} y={50} z={84} c="#151716" cls="is-mesh" />
          <Box w={60} h={4} d={6} x={-42} y={108} z={83} c="#e9ebe8" />
          {/* the locker beside the desk: tall, cream door in a dark green frame, keypad near the top */}
          <Box w={58} h={130} d={64} x={126} y={0} z={-26} c={CREAM} cls={`is-locker${locker.length ? ' is-open' : ''}`}>
            <i className="bs__keypad" />
          </Box>
          <Box w={60} h={3} d={66} x={125} y={130} z={-27} c={CREAM} />
          {locker.length > 0 && <Box w={50} h={120} d={2} x={130} y={5} z={-20} c="#0c0e0d" />}
          {locker.length > 0 && (
            <div className="bs__out" style={{ transform: 'translate3d(146px, -84px, 14px)' }}>
              {locker.map((b, i) => <i key={b.name} style={{ ['--c' as string]: SPINES[(i + 2) % SPINES.length], ['--i' as string]: i }} />)}
            </div>
          )}
          {/* elsewhere: tags on the floor beside the desk */}
          {places.map((p, i) => (
            <div key={p} className="bs__tag" style={{ transform: `translate3d(${-120 + i * 90}px, -14px, 110px)`, ['--i' as string]: i }}>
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
