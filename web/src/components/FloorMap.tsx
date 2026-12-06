import { useLayoutEffect, useRef, useState } from 'react';

/**
 * 그린램프 만촌 안내도 (from its own 피난 안내도): 그린스퀘어 on the left, 라운지1 with 푸드룸 and 리셉션 above, the gate
 * corridor, 라운지2, 클래스룸2 along the bottom and 클래스룸1 on the right. The floor is laid at an angle, the rooms rise
 * one after another, the way is drawn from the student's seat through the halls to where to go, a dot walks it and a
 * pin marks the place. A plan of the rooms, not a measured map.
 */
export type Zone = 'desk' | 'cell' | 'square' | 'lounge' | 'lounge2' | 'food' | 'reception' | 'study' | 'reception2' | 'door' | 'exitL' | 'exitR';

// 클래스룸1 싱글석 (C.S00), 클래스룸2 셀석 (C00), 그린스퀘어 (G00)
const ZONES: { id: Zone; name: string; sub?: string; x: number; y: number; w: number; h: number; exit?: boolean }[] = [
  { id: 'exitL', name: '비상구', x: 25, y: 0, w: 20, h: 16, exit: true },
  { id: 'exitR', name: '비상구', x: 84, y: 7, w: 16, h: 14, exit: true },
  { id: 'study', name: '그룹 스터디룸', x: 29, y: 26, w: 9.5, h: 9 },
  { id: 'reception2', name: '리셉션', x: 29, y: 35.5, w: 9.5, h: 4.5 },
  { id: 'square', name: '그린스퀘어', sub: 'G', x: 0, y: 40.5, w: 44.5, h: 59.5 },
  { id: 'lounge', name: '라운지1', x: 45, y: 26.5, w: 12.5, h: 33.5 },
  { id: 'food', name: '푸드룸', x: 58, y: 27, w: 8.5, h: 9 },
  { id: 'reception', name: '리셉션', x: 58, y: 37, w: 8.5, h: 13 },
  { id: 'door', name: '게이트', x: 67.5, y: 37, w: 6.5, h: 9 },
  { id: 'lounge2', name: '라운지2', x: 74.5, y: 29, w: 5.5, h: 31 },
  { id: 'desk', name: '클래스룸1', sub: 'C.S', x: 80.5, y: 21.5, w: 19.5, h: 73.5 },
  { id: 'cell', name: '클래스룸2', sub: 'C', x: 45, y: 60.5, w: 35, h: 36.5 },
];
const center = (z: Zone) => { const r = ZONES.find((x) => x.id === z)!; return [r.x + r.w / 2, r.y + r.h / 2] as const; };
// from each room through its door to the hall in front of the gate (73, 56)
const HUB: [number, number] = [73, 56];
const TOP: [number, number][] = [[27, 25], [70.8, 25], [70.8, 56], HUB];
const HALL: Partial<Record<Zone, [number, number][]>> = {
  square: [[22, 70], [42, 56], HUB],
  desk: [[90, 58], [82, 58], HUB],
  cell: [[62, 78], [76, 62], HUB],
  lounge: [[51, 43], [51, 56], HUB],
  lounge2: [[77.2, 45], [77.2, 56], HUB],
  food: [[62, 31.5], [57.5, 31.5], [57.5, 56], HUB],
  reception: [[62, 43], [57.5, 43], [57.5, 56], HUB],
  door: [[70.8, 41.5], [70.8, 56], HUB],
  study: [[33.5, 30.5], [27, 30.5], ...TOP],
  reception2: [[33.5, 37.7], [27, 37.7], ...TOP],
  exitL: [[35, 12], [35, 25], [70.8, 25], [70.8, 56], HUB],
  exitR: [[90, 16], [90, 25], [70.8, 25], [70.8, 56], HUB],
};

function route(from: Zone, to: Zone): [number, number][] {
  if (from === to) return [[...center(from)]];
  return [...(HALL[from] ?? [[...center(from)], HUB]), ...[...(HALL[to] ?? [[...center(to)], HUB])].reverse()];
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
            <div key={z.id} data-z={z.id} className={`fm__zone${z.exit ? ' is-exit' : ''}${z.id === to ? ' is-to' : ''}${z.id === from ? ' is-from' : ''}`}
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
        <span key={z.id} className={`fm__label${z.exit ? ' is-exit' : ''}${z.w < 10 ? ' is-small' : ''}${z.id === to ? ' is-to' : ''}${z.id === from ? ' is-from' : ''}`} style={{ left: spots[z.id][0], top: spots[z.id][1] }}>
          {z.name}{z.sub && !(seat && z.id === from) ? <small>{z.sub}</small> : null}
        </span>
      ))}
      {seat && spots.me && <span className="fm__seat is-me num" style={{ left: spots.me[0], top: spots.me[1] }}>{seat}</span>}
      {toSeat && spots.pin && <span className="fm__seat is-to num" style={{ left: spots.pin[0], top: spots.pin[1] }}>{toSeat}</span>}
    </figure>
  );
}
