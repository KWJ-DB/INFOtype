import { useLayoutEffect, useRef, useState } from 'react';

/**
 * 독서실 안내도: the floor tilted into 3D, the place to go lit and a dotted path running to it from where the kiosk is
 * (클래스룸·고정석 C). A plan of the zones, not a measured map.
 */
export type Zone = 'desk' | 'square' | 'lounge' | 'reception' | 'door';

const ZONES: { id: Zone; name: string; sub?: string; x: number; y: number; w: number; h: number }[] = [
  { id: 'desk', name: '클래스룸 · 고정석', sub: 'C', x: 0, y: 0, w: 46, h: 58 },
  { id: 'square', name: '스퀘어', sub: 'G', x: 54, y: 0, w: 46, h: 40 },
  { id: 'lounge', name: '라운지', x: 54, y: 48, w: 46, h: 26 },
  { id: 'reception', name: '리셉션', x: 0, y: 66, w: 46, h: 16 },
  { id: 'door', name: '출입구', x: 30, y: 88, w: 40, h: 12 },
];
const center = (z: Zone) => { const r = ZONES.find((x) => x.id === z)!; return [r.x + r.w / 2, r.y + r.h / 2] as const; };
// corridor points between the zones (the walk goes along them, not through walls)
const HALL: Record<Zone, [number, number][]> = {
  desk: [[23, 29], [23, 62], [50, 62]],
  square: [[77, 20], [50, 20], [50, 62]],
  lounge: [[77, 61], [50, 61], [50, 62]],
  reception: [[23, 74], [50, 74], [50, 62]],
  door: [[50, 94], [50, 62]],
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
