import { post } from './api';

/**
 * 컴시간 refuses the API server, so the week data is fetched from here (through the site's own relay, which
 * runs near the student) and handed to the API. Nothing is shown; the result says what happened.
 */
let euckr: Map<string, string> | null = null;
function encodeEucKr(text: string) {
  if (!euckr) {
    euckr = new Map();
    const dec = new TextDecoder('euc-kr');
    for (let lead = 0xb0; lead <= 0xc8; lead += 1) {
      for (let trail = 0xa1; trail <= 0xfe; trail += 1) {
        const ch = dec.decode(new Uint8Array([lead, trail]));
        if (ch.length === 1 && ch !== '�') euckr.set(ch, `%${lead.toString(16).toUpperCase()}%${trail.toString(16).toUpperCase()}`);
      }
    }
  }
  let out = '';
  for (const ch of text) out += /[A-Za-z0-9]/.test(ch) ? ch : euckr.get(ch) ?? '';
  return out;
}
const cut = (text: string) => text.slice(0, text.lastIndexOf('}') + 1);
async function relay(path: string) {
  const res = await fetch(`/api/comci/${path}`, { credentials: 'omit' });
  const text = await res.text();
  if (!res.ok) {
    let why = `HTTP ${res.status}`;
    try { why = JSON.parse(text).error || why; } catch { /* plain text */ }
    throw new Error(res.status === 403 ? '컴시간이 접속을 거절했어요 (403)' : why);
  }
  return text;
}

export type ComciState = { schoolName: string; schoolOffice?: string; comciganCode?: string };
const KEY = 'comci.synced';

/** Fetch this week and next from 컴시간 and give them to the API. Throws with a readable reason. */
export async function syncComcigan(s: ComciState) {
  if (!s.schoolName) throw new Error('학교를 먼저 연결해 주세요');
  const page = await relay('st');
  const url = page.match(/url\s*:\s*['"]\.?\/?(\d+)\?(\w+)['"]/);
  const sc = page.match(/sc_data\(\s*['"](\d+_)['"]/);
  if (!url || !sc) throw new Error('컴시간 페이지 형식이 바뀌어서 읽지 못했어요');
  let code = s.comciganCode || '';
  let name = s.schoolName;
  if (!code) {
    const found = JSON.parse(cut(await relay(`${url[1]}?${url[2]}${encodeEucKr(s.schoolName.trim())}`))) as { 학교검색?: [number, string, string, number][] };
    const hits = (found['학교검색'] ?? []).map((r) => ({ region: String(r[1]), name: String(r[2]), code: String(r[3]) })).filter((h) => h.name === s.schoolName);
    const best = hits.length === 1 ? hits[0] : hits.find((h) => (s.schoolOffice ?? '').startsWith(h.region.slice(0, 2)));
    if (!best) throw new Error('컴시간에서 우리 학교를 찾지 못했어요');
    code = best.code; name = best.name;
  }
  const weeks: string[] = [];
  for (const r of [1, 2]) {
    const text = await relay(`${url[1]}?${btoa(`${sc[1]}${code}_0_${r}`)}`).catch(() => '');
    if (text.includes('{')) weeks.push(cut(text));
  }
  if (!weeks.length) throw new Error('컴시간에서 이번 주 자료를 받지 못했어요');
  await post('/api/school/comcigan/push', { code, name, weeks });
  try { localStorage.setItem(KEY, String(Date.now())); } catch { /* private mode */ }
}

/** Quietly refresh a few times a day; failures are left for the notice on the timetable to explain. */
export function syncComciganIfStale(s: ComciState, maxAgeMs = 3 * 3600e3) {
  let last = 0;
  try { last = Number(localStorage.getItem(KEY) || 0); } catch { /* private mode */ }
  if (Date.now() - last < maxAgeMs) return Promise.resolve(false);
  try { localStorage.setItem(KEY, String(Date.now() - maxAgeMs + 10 * 60e3)); } catch { /* private mode */ }
  return syncComcigan(s).then(() => true, () => false);
}
