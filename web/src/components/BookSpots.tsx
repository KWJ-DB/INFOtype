import type { CSSProperties, ReactNode } from 'react';

/**
 * 책 위치, as the student's own 개인석 in 3D: the white desk with its partitions and the shelf over it, and the locker
 * built into the desk. A book kept at the desk stands on the shelf; one kept in the locker slides out as its door swings
 * open; anything kept elsewhere (집, 학원, 가방 …) waits on a tag beside the desk. Packed books are gone from the scene.
 */
type Book = { name: string; location?: string; packed?: boolean };
const SPINES = ['#00aa73', '#2f6e57', '#c9b98f', '#59c6a2', '#7d8a84', '#e0a84a'];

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
          {/* partitions: back and two sides, white with a dark green top edge */}
          <Box w={260} h={128} d={6} x={-130} y={0} z={-80} c="#dfe3df" cls="is-wall" />
          <Box w={6} h={62} d={130} x={-136} y={66} z={-80} c="#cfd6d1" cls="is-wall" />
          <Box w={6} h={62} d={130} x={130} y={66} z={-80} c="#cfd6d1" cls="is-wall" />
          <Box w={272} h={6} d={6} x={-136} y={128} z={-80} c="#2f6e57" />
          {/* shelf over the desk, its books */}
          <Box w={250} h={5} d={36} x={-125} y={96} z={-74} c="#f6f5f1" />
          <div className="bs__row" style={{ transform: 'translate3d(-115px, -101px, -56px)' }}>
            {desk.map((b, i) => <i key={b.name} className="bs__spine" style={{ ['--c' as string]: SPINES[i % SPINES.length], ['--h' as string]: `${26 + ((i * 7) % 10)}px`, ['--i' as string]: i }} />)}
          </div>
          {/* white desk top on a leg, and the locker built in under it on the right */}
          <Box w={260} h={8} d={120} x={-130} y={58} z={-74} c="#fbfbf8" cls="is-desk" />
          <Box w={8} h={58} d={110} x={-122} y={0} z={-70} c="#efeee9" />
          <Box w={90} h={56} d={110} x={34} y={0} z={-70} c="#d9ded9" cls={`is-locker${locker.length ? ' is-open' : ''}`}>
            <i className="bs__handle" />
          </Box>
          {locker.length > 0 && <Box w={80} h={46} d={2} x={39} y={5} z={-60} c="#0c0e0d" />}
          {locker.length > 0 && (
            <div className="bs__out" style={{ transform: 'translate3d(70px, -48px, 10px)' }}>
              {locker.map((b, i) => <i key={b.name} style={{ ['--c' as string]: SPINES[(i + 2) % SPINES.length], ['--i' as string]: i }} />)}
            </div>
          )}
          {/* elsewhere: tags on the floor beside the desk */}
          {places.map((p, i) => (
            <div key={p} className="bs__tag" style={{ transform: `translate3d(${170 + i * 10}px, -14px, ${-40 + i * 60}px)`, ['--i' as string]: i }}>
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
