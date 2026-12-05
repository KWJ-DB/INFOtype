import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';

export type Bld = { lat: number; lon: number; w: number; d: number; lv: number; name?: string };
export type Route = { found: true; from: { lat: number; lon: number; name: string }; to: { lat: number; lon: number; name: string }; walk: number; car: number | null; meters: number; line: [number, number][]; lead: number; buildings?: Bld[] };

export function useRoute(to?: string | null) {
  return useQuery({
    queryKey: ['route', to],
    queryFn: () => get<Route | { found: false }>(`/api/kiosk/route?to=${encodeURIComponent(to!)}`),
    enabled: Boolean(to),
    staleTime: 10 * 60_000,
    refetchInterval: 10 * 60_000,
  });
}

const hm = (m: number) => `${String(Math.floor((((m % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:${String(((m % 60) + 60) % 60).padStart(2, '0')}`;

const hash = (a: number, b: number) => { const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return x - Math.floor(x); };
/** distance from (x, y) to a polyline, in the same units */
function off(x: number, y: number, pl: (readonly [number, number])[]) {
  let best = Infinity;
  for (let i = 1; i < pl.length; i += 1) {
    const [ax, ay] = pl[i - 1], [bx, by] = pl[i];
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L));
    best = Math.min(best, Math.hypot(x - (ax + t * dx), y - (ay + t * dy)));
  }
  return best;
}

type Box = { x: number; y: number; w: number; d: number; h: number; t: number; to?: boolean };

/** One building: a box standing on the ground (x, y in % of it; w, d, h in px), rising when shown. */
function Tower({ b }: { b: Box }) {
  return (
    <div className={`rb${b.to ? ' is-to' : ''}`} style={{ left: `${b.x}%`, top: `${b.y}%`, ['--w' as string]: `${b.w}px`, ['--d' as string]: `${b.d}px`, ['--h' as string]: `${b.h}px`, ['--t' as string]: `${b.t}ms` }}>
      <div className="rb__in">
        <i className="rb__f is-top" /><i className="rb__f is-s" /><i className="rb__f is-n" /><i className="rb__f is-w" /><i className="rb__f is-e" />
      </div>
    </div>
  );
}

/**
 * 학원 가는 길: the town between here and the 학원 in 3D — its buildings rise from the ground one after another from the
 * 독서실 outwards, then the walk draws itself through them and a dot walks it; the minutes and when to leave under it.
 * Buildings are OpenStreetMap's where it has them, otherwise blocks placed off the line.
 */
export function RouteMap({ route, start, title }: { route: Route; start?: number; title: string }) {
  const pts = route.line.length > 1 ? route.line : [[route.from.lon, route.from.lat], [route.to.lon, route.to.lat]] as [number, number][];
  const kx = Math.cos((route.from.lat * Math.PI) / 180);
  const xs = pts.map(([lon]) => lon * kx), ys = pts.map(([, lat]) => -lat);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY) || 1e-4;
  const ox = (80 - ((maxX - minX) / span) * 80) / 2 + 10, oy = (80 - ((maxY - minY) / span) * 80) / 2 + 10;
  const toP = (lon: number, lat: number) => [ox + ((lon * kx - minX) / span) * 80, oy + ((-lat - minY) / span) * 80] as const;
  const path = pts.map(([lon, lat]) => toP(lon, lat));
  const d = path.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`).join(' ');
  const [sx, sy] = path[0];
  const [ex, ey] = path[path.length - 1];
  const GROUND = 520;
  const ppm = (GROUND * 0.8) / (span * 111320);
  const pct = (m: number) => ((m * ppm) / GROUND) * 100;
  const towers: Box[] = [];
  const real = (route.buildings ?? []).filter((b) => b.w * ppm > 3 && b.d * ppm > 3);
  if (real.length >= 12) {
    for (const b of real) {
      const [x, y] = toP(b.lon, b.lat);
      if (x < 1 || x > 99 || y < 1 || y > 99) continue;
      towers.push({ x, y, w: Math.min(70, b.w * ppm), d: Math.min(70, b.d * ppm), h: Math.max(5, Math.min(90, b.lv * 3 * ppm * 1.4)), t: 0 });
    }
  } else {
    // no map data: a town of blocks, kept off the walk
    const cell = 6.4, road = Math.max(4.6, pct(18));
    for (let gx = cell / 2; gx < 100; gx += cell) for (let gy = cell / 2; gy < 100; gy += cell) {
      const r = hash(gx, gy);
      if (r < 0.34) continue;
      const w = cell * (0.48 + hash(gy, gx) * 0.32), dd = cell * (0.48 + hash(gx * 2, gy) * 0.32);
      if (off(gx, gy, path) < road + Math.max(w, dd) / 2) continue;
      const tall = hash(gx * 3, gy * 5);
      towers.push({ x: gx, y: gy, w: (w / 100) * GROUND, d: (dd / 100) * GROUND, h: 6 + tall * tall * tall * 78, t: 0 });
    }
  }
  // the 학원's own building, lit
  towers.push({ x: ex + 3, y: ey - 3, w: 20, d: 20, h: 54, t: 0, to: true });
  // rising from the 독서실 outwards
  for (const b of towers) b.t = 250 + Math.hypot(b.x - sx, b.y - sy) * 11;
  const byCar = route.walk > 35 && route.car != null;
  const mins = byCar ? route.car! : route.walk;
  const km = route.meters >= 1000 ? `${(route.meters / 1000).toFixed(1)}km` : `${route.meters}m`;
  const drawAt = 250 + 100 * 11 * 0.75;
  return (
    <figure className="rmap" aria-label={`${title} 가는 길`} style={{ ['--draw' as string]: `${drawAt}ms` }}>
      <div className="rmap__stage">
        <div className="rmap__cam">
          <div className="rmap__ground" style={{ width: GROUND, height: GROUND, margin: `${-GROUND / 2}px 0 0 ${-GROUND / 2}px` }}>
            <svg viewBox="0 0 100 100" className="rmap__svg" aria-hidden>
              <defs>
                <pattern id="rmap-grid" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M5 0H0V5" fill="none" className="rmap__gridline" /></pattern>
                <radialGradient id="rmap-fade"><stop offset="55%" stopColor="#fff" /><stop offset="100%" stopColor="#fff" stopOpacity="0" /></radialGradient>
                <mask id="rmap-mask"><rect width="100" height="100" fill="url(#rmap-fade)" /></mask>
              </defs>
              <rect x="0" y="0" width="100" height="100" fill="url(#rmap-grid)" mask="url(#rmap-mask)" />
              <path d={d} className="rmap__road" />
              <path d={d} className="rmap__trail" pathLength={1} />
              <path d={d} className="rmap__run" pathLength={1} id="rmap-path" />
              <circle r="1.5" className="rmap__walker" opacity="0">
                <set attributeName="opacity" to="1" begin={`${(drawAt + 1300) / 1000}s`} />
                <animateMotion dur="4.5s" repeatCount="indefinite" begin={`${(drawAt + 1300) / 1000}s`}><mpath href="#rmap-path" /></animateMotion>
              </circle>
              <circle cx={sx} cy={sy} r="2" className="rmap__from" />
            </svg>
            {towers.map((b, i) => <Tower key={i} b={b} />)}
            <i className="rmap__pin" style={{ left: `${ex}%`, top: `${ey}%` }}><b /></i>
            <span className="rmap__tag is-from" style={{ left: `${sx}%`, top: `${sy}%` }}>독서실</span>
            <span className="rmap__tag is-to" style={{ left: `${ex}%`, top: `${ey}%` }}>{title}</span>
          </div>
        </div>
      </div>
      <figcaption className="rmap__cap">
        <span><b className="num">{mins}</b>분 {byCar ? '차로' : '걸어서'}</span>
        <span className="num">{km}</span>
        {start != null && <span className="num">{hm(start - route.lead)} 출발</span>}
      </figcaption>
    </figure>
  );
}
