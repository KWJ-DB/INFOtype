import { useQuery } from '@tanstack/react-query';
import { get } from '../lib/api';

export type Route = { found: true; from: { lat: number; lon: number; name: string }; to: { lat: number; lon: number; name: string }; walk: number; car: number | null; meters: number; line: [number, number][]; lead: number };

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

/**
 * 학원 가는 길: the walk drawn on a tilted ground, the line running out from the 독서실 and a dot walking it, with the
 * minutes and when to leave. The ground is the route's own box (no map tiles).
 */
export function RouteMap({ route, start, title }: { route: Route; start?: number; title: string }) {
  const pts = route.line.length > 1 ? route.line : [[route.from.lon, route.from.lat], [route.to.lon, route.to.lat]] as [number, number][];
  const kx = Math.cos((route.from.lat * Math.PI) / 180);
  const xs = pts.map(([lon]) => lon * kx), ys = pts.map(([, lat]) => -lat);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY) || 1e-4;
  const P = (i: number) => [10 + ((xs[i] - minX) / span) * 80 + (80 - ((maxX - minX) / span) * 80) / 2, 10 + ((ys[i] - minY) / span) * 80 + (80 - ((maxY - minY) / span) * 80) / 2] as const;
  const d = pts.map((_, i) => { const [x, y] = P(i); return `${i ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)}`; }).join(' ');
  const [sx, sy] = P(0);
  const [ex, ey] = P(pts.length - 1);
  const byCar = route.walk > 35 && route.car != null;
  const mins = byCar ? route.car! : route.walk;
  const km = route.meters >= 1000 ? `${(route.meters / 1000).toFixed(1)}km` : `${route.meters}m`;
  return (
    <figure className="rmap" aria-label={`${title} 가는 길`}>
      <div className="rmap__stage">
        <div className="rmap__ground">
          <svg viewBox="0 0 100 100" className="rmap__svg" aria-hidden>
            <defs>
              <pattern id="rmap-grid" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M6 0H0V6" fill="none" className="rmap__gridline" /></pattern>
            </defs>
            <rect x="0" y="0" width="100" height="100" fill="url(#rmap-grid)" />
            <path d={d} className="rmap__trail" pathLength={1} />
            <path d={d} className="rmap__run" pathLength={1} id="rmap-path" />
            <circle r="1.8" className="rmap__walker">
              <animateMotion dur="5s" repeatCount="indefinite" begin="1.4s" rotate="auto"><mpath href="#rmap-path" /></animateMotion>
            </circle>
            <circle cx={sx} cy={sy} r="2.4" className="rmap__from" />
          </svg>
          <i className="rmap__pin" style={{ left: `${ex}%`, top: `${ey}%` }}><b /></i>
          <span className="rmap__tag is-from" style={{ left: `${sx}%`, top: `${sy}%` }}>독서실</span>
          <span className="rmap__tag is-to" style={{ left: `${ex}%`, top: `${ey}%` }}>{title}</span>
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
