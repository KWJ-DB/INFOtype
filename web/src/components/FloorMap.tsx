import { useLayoutEffect, useRef, useState } from 'react';

/**
 * 그린램프 만촌 안내도: the floor laid at an angle, the rooms rising one after another, the way drawn from the student's
 * seat to where to go, a dot walking it and a pin on the place. A plan of the rooms, not a measured map.
 */
export type Zone = 'desk' | 'cell' | 'square' | 'lounge' | 'canteen' | 'food' | 'search' | 'reception' | 'door';

// 클래스룸1 싱글석 (C.S00), 클래스룸2 셀석 (C00), 그린스퀘어 (G00), 라운지, 캔틴, 푸드룸, 서치, 리셉션, 출입구
const ZONES: { id: Zone; name: string; sub?: string; x: number; y: number; w: number; h: number }[] = [
  { id: 'desk', name: '클래스룸1', sub: '싱글석 C.S', x: 0, y: 0, w: 44, h: 30 },
  { id: 'cell', name: '클래스룸2', sub: '셀석 C', x: 0, y: 34, w: 44, h: 24 },
  { id: 'square', name: '그린스퀘어', sub: 'G', x: 52, y: 0, w: 48, h: 36 },
  { id: 'lounge', name: '라운지', x: 52, y: 42, w: 22, h: 22 },
  { id: 'canteen', name: '캔틴', x: 78, y: 42, w: 22, h: 22 },
  { id: 'food', name: '푸드룸', x: 0, y: 64, w: 20, h: 18 },
  { id: 'search', name: '서치', x: 24, y: 64, w: 20, h: 18 },
  { id: 'reception', name: '리셉션', x: 52, y: 70, w: 48, h: 12 },
  { id: 'door', name: '출입구', x: 30, y: 88, w: 40, h: 12 },
];
const center = (z: Zone) => { const r = ZONES.find((x) => x.id === z)!; return [r.x + r.w / 2, r.y + r.h / 2] as const; };
// from each room out to the corridor (x 48)
const HALL: Record<Zone, [number, number][]> = {
  desk: [[22, 15], [48, 15]],
  cell: [[22, 46], [48, 46]],
  square: [[76, 18], [48, 18]],
  lounge: [[63, 53], [48, 53]],
  canteen: [[89, 53], [89, 67], [48, 67]],
  food: [[10, 73], [10, 85], [48, 85]],
  search: [[34, 73], [34, 85], [48, 85]],
  reception: [[76, 76], [48, 76]],
  door: [[50, 94], [48, 85]],
};

function route(from: Zone, to: Zone): [number, number][] {
  if (from === to) return [[...center(from)]];
  return [...HALL[from], ...[...HALL[to]].reverse()];
}

export function FloorMap({ from = 'desk', to, label, seat, toSeat }: { from?: Zone; to: Zone; label?: string; seat?: string; toSeat?: string }) {
  const box = useRef<HTMLElement>(null);
  // the names stand upright over the tilted floor: placed where each room lands on screen
  const [spots, setSpots] = useState<Record<string, [number, number]>>({});
  useLayoutEffect(() => {
    const place = () => {
      const root = box.current;
      if (!root) return;
      const o = root.getBoundingClientRect();
      const next: Record<string, [number, number]> = {};
      root.querySelectorAll<HTMLElement>('[data-z]').forEach((el) => { const r = el.getBoundingClientRect(); next[el.dataset.z!] = [r.left + r.width / 2 - o.left, r.top + r.height / 2 - o.top]; });
      setSpots(next);
    };
    const t = window.setTimeout(place, 1000);
    window.addEventListener('resize', place);
    return () => { window.clearTimeout(t); window.removeEventListener('resize', place); };
  }, []);
  const pts = route(from, to);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const [tx, ty] = center(to);
  const [fx, fy] = center(from);
  return (
    <figure className="fm" aria-label={label ?? '이동 안내도'} ref={box}>
      <div className="fm__stage">
        <div className="fm__floor">
          {ZONES.map((z, i) => (
            <div key={z.id} data-z={z.id} className={`fm__zone${z.id === to ? ' is-to' : ''}${z.id === from ? ' is-from' : ''}`}
              style={{ left: `${z.x}%`, top: `${z.y}%`, width: `${z.w}%`, height: `${z.h}%`, ['--i' as string]: i }}>
              <i className="fm__wall" />
            </div>
          ))}
          <svg className="fm__path" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <path d={d} pathLength={1} className="fm__trail" />
            <path d={d} pathLength={1} className="fm__draw" id="fm-way" />
            <circle r="1.4" className="fm__dot" opacity="0">
              <set attributeName="opacity" to="1" begin="1.9s" />
              <animateMotion dur="2.6s" begin="1.9s" repeatCount="indefinite" keyPoints="0;1" keyTimes="0;1" calcMode="linear"><mpath href="#fm-way" /></animateMotion>
            </circle>
          </svg>
          <i className="fm__me" style={{ left: `${fx}%`, top: `${fy}%` }} data-z="me" aria-hidden />
          <i className="fm__pin" style={{ left: `${tx}%`, top: `${ty}%` }} data-z="pin" aria-hidden><b /></i>
        </div>
      </div>
      {ZONES.map((z) => spots[z.id] && (
        <span key={z.id} className={`fm__label${z.id === to ? ' is-to' : ''}${z.id === from ? ' is-from' : ''}`} style={{ left: spots[z.id][0], top: spots[z.id][1] }}>
          {z.name}{z.sub ? <small>{z.sub}</small> : null}
        </span>
      ))}
      {seat && spots.me && <span className="fm__seat is-me num" style={{ left: spots.me[0], top: spots.me[1] }}>{seat}</span>}
      {toSeat && spots.pin && <span className="fm__seat is-to num" style={{ left: spots.pin[0], top: spots.pin[1] }}>{toSeat}</span>}
    </figure>
  );
}
