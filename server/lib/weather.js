// @ts-check
/**
 * 날씨, from 기상청 날씨누리 for 대구 수성구 만촌3동 (where 그린램프 만촌 is): the observation now (날씨, 기온, 습도,
 * 1시간 강수량, 미세먼지) and today's forecast (최저·최고, 오전·오후 강수확률). Public pages, read every 15 minutes.
 * MET Norway's forecast when 기상청 cannot be read.
 */
const DONG = '2726056100'; // 대구광역시 수성구 만촌3동
const BASE = 'https://www.weather.go.kr/w/wnuri-fct2021/main';
const UA = 'CheckIn/1.0 (infotype.pages.dev)';
let cache = { at: 0, data: /** @type {any} */ (null) };

const text = (/** @type {string} */ h) => h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const num = (/** @type {RegExpMatchArray | null} */ m) => (m ? Number(m[1]) : null);

/** 날씨 words to the icon codes the pages use (WMO style) */
export function codeOf(/** @type {string} */ sky) {
  if (/뇌우|천둥|번개/.test(sky)) return 95;
  if (/눈/.test(sky) && /비/.test(sky)) return 67;
  if (/눈/.test(sky)) return 71;
  if (/소나기/.test(sky)) return 80;
  if (/비|빗/.test(sky)) return 61;
  if (/안개|박무|연무/.test(sky)) return 45;
  if (/흐림/.test(sky)) return 3;
  if (/구름/.test(sky)) return 2;
  return 0;
}

async function kma() {
  const [cur, fc] = await Promise.all([
    fetch(`${BASE}/current-weather.do?code=${DONG}&unit=m%2Fs&aws=N`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(7000) }).then((r) => r.text()),
    fetch(`${BASE}/digital-forecast.do?code=${DONG}&unit=m%2Fs&hr1=Y`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(7000) }).then((r) => r.text()).catch(() => ''),
  ]);
  const t = text(cur);
  const temp = num(t.match(/기온:\s*(-?[\d.]+)\s*℃/));
  if (temp == null) throw new Error('no temperature');
  const sky = (t.match(/날씨:\s*([^\s]+(?:\s[^\s기]+)?)/)?.[1] ?? '').replace(/\s*기온.*/, '').trim();
  const grade = (/** @type {string} */ label) => t.match(new RegExp(`${label}[^㎍]*?(\\d+)\\s*㎍/m³\\s*(좋음|보통|나쁨|매우나쁨)`))?.[2] ?? null;
  // today's forecast: the first day in the daily list
  const f = text(fc.slice(fc.indexOf('dfs-daily-slide"'), fc.indexOf('dfs-daily-slide"') + 3000));
  const am = num(f.match(/오전 강수확률\s*(\d+)%/)), pm = num(f.match(/오후 강수확률\s*(\d+)%/));
  const k = new Date(Date.now() + 9 * 3600e3).getUTCHours();
  return {
    temp: Math.round(temp), tempExact: temp, sky, code: codeOf(sky),
    humidity: num(t.match(/습도\s*(\d+)\s*%/)), rainMm: num(t.match(/1시간강수량\s*([\d.]+)\s*mm/)) ?? 0,
    rain: (k < 12 ? am : pm) ?? 0, min: num(f.match(/최저\s*:\s*(-?\d+)℃/)), max: num(f.match(/최고\s*:\s*(-?\d+)℃/)),
    pm10: grade('미세먼지 \\(PM10\\)'), pm25: grade('초미세먼지 \\(PM2.5\\)'), source: '기상청',
  };
}

async function metno() {
  const r = await fetch('https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=35.8582&lon=128.6466', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(7000) });
  const j = await r.json();
  const now = j.properties?.timeseries?.[0]?.data;
  const temp = Number(now?.instant?.details?.air_temperature);
  if (!Number.isFinite(temp)) throw new Error('no temperature');
  const sym = String(now?.next_1_hours?.summary?.symbol_code ?? '');
  const sky = /thunder/.test(sym) ? '뇌우' : /sleet/.test(sym) ? '비/눈' : /snow/.test(sym) ? '눈' : /rain|showers/.test(sym) ? '비' : /fog/.test(sym) ? '안개' : /cloudy/.test(sym) ? '흐림' : /partly|fair/.test(sym) ? '구름조금' : '맑음';
  return { temp: Math.round(temp), tempExact: temp, sky, code: codeOf(sky), humidity: Number(now?.instant?.details?.relative_humidity) || null, rainMm: Number(now?.next_1_hours?.details?.precipitation_amount) || 0, rain: 0, min: null, max: null, pm10: null, pm25: null, source: 'MET' };
}

export async function weatherNow() {
  if (Date.now() - cache.at < 15 * 60_000 && cache.data) return cache.data;
  let data = null;
  try { data = await kma(); } catch { try { data = await metno(); } catch { data = null; } }
  if (data) cache = { at: Date.now(), data };
  return data ?? cache.data;
}
