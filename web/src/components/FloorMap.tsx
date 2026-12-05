import { useLayoutEffect, useRef, useState } from 'react';

/**
 * 독서실 안내도: the floor tilted into 3D, the place to go lit and a dotted path running to it from where the kiosk is
 * (클래스룸·고정석 C). A plan of the zones, not a measured map.
 */
export type Zone = 'desk' | 'square' | 'lounge' | 'canteen' | 'food' | 'search' | 'reception' | 'door';

// 그린램프 캠퍼스의 공간 (그린램프 사이트 '공간' 안내): 싱글석 클래스룸, 그린스퀘어(자유석), 라운지, 캔틴(음료), 푸드룸(식사),
// 서치(검색·프린트), 리셉션, 출입구. The plan is schematic: where each is in the 만촌 floor is not published.
const ZONES: { id: Zone; name: string; sub?: string; x: number; y: number; w: number; h: number }[] = [
  { id: 'desk', name: '클래스룸', sub: 'C · 싱글석', x: 0, y: 0, w: 44, h: 54 },
  { id: 'square', name: '그린스퀘어', sub: 'G · 스퀘어·큐브', x: 52, y: 0, w: 48, h: 36 },
  { id: 'lounge', name: '라운지', x: 52, y: 42, w: 22, h: 22 },
  { id: 'canteen', name: '캔틴', x: 78, y: 42, w: 22, h: 22 },
  { id: 'food', name: '푸드룸', x: 0, y: 60, w: 20, h: 20 },
  { id: 'search', name: '서치', x: 24, y: 60, w: 20, h: 20 },
  { id: 'reception', name: '리셉션', x: 52, y: 70, w: 48, h: 12 },
  { id: 'door', name: '출입구', x: 30, y: 88, w: 40, h: 12 },
];
const center = (z: Zone) => { const r = ZONES.find((x) => x.id === z)!; return [r.x + r.w / 2, r.y + r.h / 2] as const; };
// corridor points: from each space out to the main corridor (x 48), which runs down to the door
const HALL: Record<Zone, [number, number][]> = {
  desk: [[22, 27], [22, 57], [48, 57]],
  square: [[76, 18], [48, 18], [48, 57]],
  lounge: [[63, 53], [48, 53], [48, 57]],
  canteen: [[89, 53], [89, 67], [48, 67], [48, 57]],
  food: [[10, 70], [10, 84], [48, 84], [48, 57]],
  search: [[34, 70], [34, 84], [48, 84], [48, 57]],
  reception: [[76, 76], [48, 76], [48, 57]],
  door: [[50, 94], [48, 84], [48, 57]],
};

function route(from: Zone, to: Zone): [number, number][] {
  if (from === to) return [[...center(from)]];
  const a = HALL[from], b = [...HALL[to]].reverse();
  return [...a, ...b.slice(1)];
}

export function FloorMap({ from = 'desk', to, label }: { from?: Zone; to: Zone; label?: string }) {
  const box = useRef<HTMLElement>(null);
  // the names stand upright over the tilted floor: placed where each zone lands on screen
  const [spots, setSpots] = useState<Record<string, [number, number]>>({});
  useLayoutEffect(() => {
    const place = () => {
      const root = box.current;
      if (!root) return;
      const o = root.getBoundingClientRect();
      const next: Record<string, [number, number]> = {};
      root.querySelectorAll<HTMLElement>('.fmap__zone').forEach((el) => { const r = el.getBoundingClientRect(); next[el.dataset.z!] = [r.left + r.width / 2 - o.left, r.top + r.height / 2 - o.top]; });
      setSpots(next);
    };
    const t = window.setTimeout(place, 950);
    window.addEventListener('resize', place);
    return () => { window.clearTimeout(t); window.removeEventListener('resize', place); };
  }, []);
  const pts = route(from, to);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x} ${y}`).join(' ');
  const [tx, ty] = center(to);
  const [fx, fy] = center(from);
  return (
    <figure className="fmap" aria-label={label ?? '이동 안내도'} ref={box}>
      <div className="fmap__stage">
        <div className="fmap__floor">
          {ZONES.map((z) => (
            <div key={z.id} data-z={z.id} className={`fmap__zone is-${z.id}${z.id === to ? ' is-to' : ''}${z.id === from ? ' is-from' : ''}`}
              style={{ left: `${z.x}%`, top: `${z.y}%`, width: `${z.w}%`, height: `${z.h}%` }} />
          ))}
          <svg className="fmap__path" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
            <path d={d} pathLength={1} className="fmap__trail" />
            <path d={d} pathLength={1} className="fmap__run" />
          </svg>
          <i className="fmap__me" style={{ left: `${fx}%`, top: `${fy}%` }} aria-hidden />
          <i className="fmap__pin" style={{ left: `${tx}%`, top: `${ty}%` }} aria-hidden><b /></i>
        </div>
      </div>
      {ZONES.map((z) => spots[z.id] && (
        <span key={z.id} className={`fmap__label${z.id === to ? ' is-to' : ''}`} style={{ left: spots[z.id][0], top: spots[z.id][1] }}>
          {z.name}{z.sub ? <small>{z.sub}</small> : null}
        </span>
      ))}
    </figure>
  );
}
