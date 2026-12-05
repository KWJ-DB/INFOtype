// @ts-check
/**
 * 학원 가는 길: from the 독서실 (그린램프 만촌, 수성에스큐브) to where the 학원 is. The place is found from the event's
 * location (an address works best) with OpenStreetMap search, the way on foot and by car from the OSM routing
 * service. Kept in memory: places for a day, routes for 10 minutes.
 */
export const HOME = { lat: 35.8582, lon: 128.6466, name: '그린램프 만촌' };
const UA = 'CheckIn/1.0 (infotype.pages.dev)';
/** @type {Map<string, { at: number, v: { lat: number, lon: number, name: string } | null }>} */
const places = new Map();
/** @type {Map<string, { at: number, v: any }>} */
const routes = new Map();
let lastSearch = 0;

async function getJson(/** @type {string} */ url) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

/** @param {string} text */
export async function findPlace(text) {
  const q = String(text || '').trim();
  if (!q) return null;
  const hit = places.get(q);
  if (hit && Date.now() - hit.at < 24 * 3600e3) return hit.v;
  // OSM search asks for at most one question a second
  const wait = lastSearch + 1100 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastSearch = Date.now();
  /** @type {{ lat: number, lon: number, name: string } | null} */
  let v = null;
  try {
    const n = await getJson(`https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=kr&viewbox=128.45,36.0,128.8,35.75&q=${encodeURIComponent(/대구/.test(q) ? q : `대구 ${q}`)}`);
    if (n?.[0]) v = { lat: Number(n[0].lat), lon: Number(n[0].lon), name: q };
  } catch { /* try the next */ }
  if (!v) {
    try {
      const p = await getJson(`https://photon.komoot.io/api/?limit=1&lat=${HOME.lat}&lon=${HOME.lon}&q=${encodeURIComponent(q)}`);
      const f = p?.features?.[0];
      // only something in 대구 counts
      if (f && Math.abs(f.geometry.coordinates[1] - HOME.lat) < 0.25 && Math.abs(f.geometry.coordinates[0] - HOME.lon) < 0.3) v = { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], name: q };
    } catch { /* not found */ }
  }
  places.set(q, { at: Date.now(), v });
  return v;
}

/** The way there: walking minutes, car minutes, metres, and the line [lon, lat][] of the walk. */
export async function routeTo(/** @type {string} */ text) {
  const q = String(text || '').trim();
  const hit = routes.get(q);
  if (hit && Date.now() - hit.at < 12 * 3600e3) return hit.v;
  const to = await findPlace(q);
  if (!to) { routes.set(q, { at: Date.now(), v: null }); return null; }
  const ll = `${HOME.lon},${HOME.lat};${to.lon},${to.lat}`;
  const [foot, car] = await Promise.all([
    getJson(`https://routing.openstreetmap.de/routed-foot/route/v1/foot/${ll}?overview=simplified&geometries=geojson`).catch(() => null),
    getJson(`https://routing.openstreetmap.de/routed-car/route/v1/driving/${ll}?overview=false`).catch(() => null),
  ]);
  const f = foot?.routes?.[0];
  const c = car?.routes?.[0];
  const v = f ? {
    from: HOME, to,
    walk: Math.max(1, Math.round(f.duration / 60)),
    car: c ? Math.max(1, Math.round(c.duration / 60)) : null,
    meters: Math.round(f.distance),
    line: /** @type {[number, number][]} */ (f.geometry?.coordinates ?? [[HOME.lon, HOME.lat], [to.lon, to.lat]]),
    buildings: /** @type {any[]} */ ([]),
  } : null;
  if (v) v.buildings = await buildingsNear(v.line).catch(() => []);
  routes.set(q, { at: Date.now(), v });
  return v;
}

/** @type {Map<string, { at: number, v: any[] }>} */
const blds = new Map();
/**
 * The buildings along the way (OpenStreetMap): each as its box (centre, size in metres) and height from its floors.
 * Only near the line, at most 160, the tallest first.
 */
async function buildingsNear(/** @type {[number, number][]} */ line) {
  const lons = line.map((p) => p[0]), lats = line.map((p) => p[1]);
  const pad = 0.0018;
  const bb = [Math.min(...lats) - pad, Math.min(...lons) - pad, Math.max(...lats) + pad, Math.max(...lons) + pad].map((x) => x.toFixed(4));
  const key = bb.join(',');
  const hit = blds.get(key);
  if (hit && Date.now() - hit.at < 7 * 24 * 3600e3) return hit.v;
  const body = `data=${encodeURIComponent(`[out:json][timeout:12];way["building"](${key});out tags bb 1500;`)}`;
  let j = null;
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
    try {
      const r = await fetch(host, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': UA }, signal: AbortSignal.timeout(14000) });
      if (r.ok) { j = await r.json(); break; }
    } catch { /* next */ }
  }
  if (!j) return [];
  const kx = Math.cos((HOME.lat * Math.PI) / 180);
  // distance (m) from a point to the line
  const near = (/** @type {number} */ lat, /** @type {number} */ lon) => {
    let best = Infinity;
    for (let i = 1; i < line.length; i += 1) {
      const ax = line[i - 1][0] * kx, ay = line[i - 1][1], bx = line[i][0] * kx, by = line[i][1], px = lon * kx;
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1e-12;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (lat - ay) * dy) / L));
      best = Math.min(best, Math.hypot(px - (ax + t * dx), lat - (ay + t * dy)) * 111320);
    }
    return best;
  };
  const v = (j.elements ?? []).filter((/** @type {any} */ e) => e.bounds).map((/** @type {any} */ e) => {
    const b = e.bounds, lat = (b.minlat + b.maxlat) / 2, lon = (b.minlon + b.maxlon) / 2;
    const lv = Number(e.tags?.['building:levels']) || (Number(e.tags?.height) ? Number(e.tags.height) / 3 : 0);
    return { lat, lon, w: Math.round((b.maxlon - b.minlon) * kx * 111320), d: Math.round((b.maxlat - b.minlat) * 111320), lv: Math.round(lv) || (e.tags?.building === 'apartments' ? 15 : 3), name: e.tags?.name ?? '', far: near(lat, lon) };
  }).filter((/** @type {any} */ x) => x.far > 8 && x.far < 170 && x.w > 6 && x.d > 6 && x.w < 220 && x.d < 220)
    .sort((/** @type {any} */ a, /** @type {any} */ b) => b.lv * b.w * b.d - a.lv * a.w * a.d).slice(0, 160)
    .map((/** @type {any} */ x) => ({ lat: x.lat, lon: x.lon, w: x.w, d: x.d, lv: Math.min(x.lv, 45), name: x.name }));
  blds.set(key, { at: Date.now(), v });
  return v;
}

/** One way, by the map: on foot, by car when the walk is over 35 minutes (and 5 to park or get off). */
export const travelOf = (/** @type {any} */ r) => (r.walk > 35 && r.car ? r.car + 5 : r.walk);
/** Minutes to leave before the class: the way there and 5 to get out. */
export const leadMinutes = (/** @type {any} */ r) => (r ? travelOf(r) + 5 : 15);

/** @type {Set<string>} */
const asking = new Set();
/**
 * The way's minutes from what is already known, without waiting (null when not yet known; then it is looked up in the
 * background so the next time has it). For the schedule's sums, which must not wait on the map.
 */
export function travelNow(/** @type {string} */ text) {
  const q = String(text || '').trim();
  if (!q || process.env.NODE_ENV === 'test') return null;
  const hit = routes.get(q);
  if ((!hit || Date.now() - hit.at > 12 * 3600e3) && !asking.has(q)) {
    asking.add(q);
    routeTo(q).catch(() => null).finally(() => asking.delete(q));
  }
  return hit?.v ? travelOf(hit.v) : null;
}
