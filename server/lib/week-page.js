// @ts-check
import { addDays, kstTime, mondayOf, todayKST, weekdayOf } from './dates.js';
import { busyForRange } from '../routes/schedule.js';
import { schoolMeals } from '../routes/school.js';
import { nextSchoolDay, suppliesFor } from '../routes/daily.js';
import { many } from '../db/pool.js';
import { config } from '../config.js';

/** Same colours as the site's timetable (web/src/lib/colors.ts). */
const PALETTE = ['#86acd7', '#8bbca3', '#d9a099', '#b6a4d8', '#d7b77c', '#8fc5bf', '#d6a1b6', '#aaa5bc'];
function subjectColor(/** @type {string[]} */ subjects, /** @type {string} */ name) {
  if (!name) return '#9aa1ab';
  const exact = subjects.indexOf(name);
  if (exact >= 0) return PALETTE[exact % PALETTE.length];
  const partial = subjects.findIndex((x) => name.includes(x) || x.includes(name));
  if (partial >= 0) return PALETTE[partial % PALETTE.length];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PALETTE[(subjects.length + (h % 4)) % PALETTE.length];
}
/** 학원 keeps its yellow family; each academy gets its own shade of it (same list as the site). */
const ACADEMY_SHADES = ['#f1c644', '#f0a95c', '#dcc65a', '#f3b98a', '#e6d27a', '#eb9d6e'];
const ACADEMY_WORDS = /학원|샘|쌤|선생님|과외|강의|인강|ET\b|틀잡|지대연|김채원|손샘|릴라|클리닉|특강/;
function academyColor(/** @type {string} */ title) {
  const name = String(title || '').split(/\s*[·|]\s*/)[0].replace(/\s*(숙제|보강|수업|클리닉|특강)$/u, '').trim();
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return ACADEMY_SHADES[h % ACADEMY_SHADES.length];
}
/** A long task name cut down to what matters on a small screen. */
const brief = (/** @type {unknown} */ v) => String(v ?? '').replace(/\s*[(（][^)）]*[)）]/gu, ' ').replace(/(^|\s)(고등|중등)(?=\s)/gu, ' ').replace(/\s+/g, ' ').trim();
const KIND_COLOR = /** @type {Record<string, string>} */ ({ lunch: '#d7b77c', meal: '#d7b77c', trip: '#9aa1ab', task: '#2f7be5', recurring: '#8fa3c7', change: '#b6a4d8', session: '#d6a1b6', assessment: '#d9a099' });

const esc = (/** @type {unknown} */ v) => String(v ?? '').replace(/[&<>"']/g, (c) => /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const hm = (/** @type {number} */ m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const toMin = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const WD = ['일', '월', '화', '수', '목', '금', '토'];
const md = (/** @type {string} */ d) => `${Number(d.slice(5, 7))}월 ${Number(d.slice(8, 10))}일 (${WD[weekdayOf(d)]})`;
const KIND = /** @type {Record<string, string>} */ ({ lesson: '수업', lunch: '점심', meal: '식사', trip: '귀가', task: '할 일', recurring: '일정', change: '일정', session: '수행', assessment: '평가' });

/**
 * A light page that opens instantly from the iPhone home screen: today's plan, the school lunch,
 * this week's class timetable and tomorrow. No app to load, no sign-in (the secret link is the key).
 */
// Static files (icons) and the scan page live on the site, never on the API host: absolute links keep them
// working when this page is opened straight from the API (Cloudflare daily limit).
const SITE = config.baseUrl;

export async function weekPage(/** @type {string} */ userId, manifestHref = '', scanHref = '/scan') {
  if (scanHref.startsWith('/')) scanHref = SITE + scanHref;
  const today = todayKST();
  const wd = weekdayOf(today);
  // On the weekend the week ahead is the useful one.
  const monday = wd === 6 ? addDays(today, 2) : wd === 0 ? addDays(today, 1) : mondayOf(today);
  const from = today < monday ? today : monday;
  const to = addDays(monday, 6);
  const bringDay = nextSchoolDay(today);
  const [week, meals, tasks, due, ddays, bring, mats] = await Promise.all([
    busyForRange(userId, from, to, { external: false }),
    schoolMeals(userId, today, today).catch(() => []),
    many(`SELECT title, due_date::text AS due_date, start_time FROM tasks WHERE user_id=$1 AND completed=false AND NOT dropped AND due_date <= $2 AND due_date >= $3 ORDER BY due_date, start_time NULLS LAST LIMIT 12`, [userId, today, addDays(today, -14)]),
    many(`SELECT title, subject, kind, deadline::text AS deadline FROM assessments WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2 AND $3 ORDER BY deadline LIMIT 6`, [userId, today, addDays(today, 21)]),
    many(`SELECT title, date::text AS date FROM ddays WHERE user_id=$1 AND date >= $2 ORDER BY pinned DESC, date LIMIT 2`, [userId, today]).catch(() => []),
    suppliesFor(userId, bringDay).catch(() => []),
    import('../routes/materials.js').then((m) => m.todayPlans(userId)).catch(() => ({ items: [] })),
  ]);
  const days = /** @type {any[]} */ (week.days);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const settings = /** @type {any} */ (week.settings);
  const subjects = /** @type {string[]} */ (settings.subjects || []);
  const colorOf = (/** @type {any} */ b) => (b.kind === 'lesson' ? subjectColor(subjects, String(b.title || '')) : b.kind !== 'task' && (b.category === '학원' || ACADEMY_WORDS.test(String(b.title || ''))) ? academyColor(String(b.title || '')) : KIND_COLOR[b.kind] || '#9aa1ab');
  const dleft = (/** @type {string} */ d) => Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
  const periods = /** @type {{ period: number, start: string, end: string }[]} */ (settings.periods || []);
  const schoolDays = days.filter((d) => d.date >= monday && d.date <= to && (d.weekday >= 1 && d.weekday <= 5 || d.blocks.some((/** @type {any} */ b) => b.kind === 'lesson')));

  const agenda = (/** @type {any} */ d) => {
    const rows = (d?.blocks ?? []).filter((/** @type {any} */ b) => b.start != null && b.end != null && !b.cancelled && b.kind !== 'external').sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start);
    const top = (d?.allDay ?? []).filter((/** @type {any} */ b) => !b.cancelled);
    if (!rows.length && !top.length) return '<p class="empty">일정이 없어요</p>';
    return `${top.map((/** @type {any} */ b) => `<div class="chip">${esc(b.title)}</div>`).join('')}<ol class="agenda">${rows.map((/** @type {any} */ b) => `<li class="k-${esc(b.kind)}${b.changed ? ' changed' : ''}${b.completed ? ' done' : ''}" style="--c:${colorOf(b)}" data-s="${b.start}" data-e="${b.end}"><time>${hm(b.start)}<span>–${hm(b.end)}</span></time><b>${esc(b.kind === 'lesson' && b.period ? `${b.period}교시 ${b.title}` : b.title)}</b><i>${esc(KIND[b.kind] ?? '')}</i></li>`).join('')}</ol>`;
  };

  const cell = (/** @type {any} */ d, /** @type {{ period: number, start: string, end: string }} */ p) => {
    const s = toMin(p.start);
    const e = toMin(p.end);
    const b = (d?.blocks ?? []).find((/** @type {any} */ x) => x.kind === 'lesson' && !x.cancelled && x.start < e && x.end > s);
    if (!b) return '<td class="none"></td>';
    return `<td class="${b.changed ? 'changed' : ''}" style="--c:${colorOf(b)}">${esc(b.title)}</td>`;
  };

  const hasLesson = (/** @type {{ period: number, start: string, end: string }} */ p) => schoolDays.some((d) => cell(d, p) !== '<td class="none"></td>');
  const lunch = /** @type {any[]} */ (meals).find((x) => x.meal === '중식') ?? /** @type {any[]} */ (meals)[0];
  const tomorrow = addDays(today, 1);
  // The widget card at the top (same look as the .png widget): now, next three, lunch, tasks, school events.
  const todayDay = byDate.get(today);
  const cardBlocks = (todayDay?.blocks ?? []).filter((/** @type {any} */ b) => b.start != null && b.end != null && !b.cancelled && !b.completed && b.kind !== 'external' && b.kind !== 'lunch' || (b.kind === 'lunch' && !b.cancelled))
    .sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start)
    .map((/** @type {any} */ b) => ({ t: b.kind === 'lesson' && b.period ? `${b.period}교시 ${b.title}` : String(b.title || ''), s: b.start, e: b.end }));
  const events = (todayDay?.allDay ?? []).filter((/** @type {any} */ b) => b.kind === 'academic' || b.kind === 'change').map((/** @type {any} */ b) => String(b.title));
  const card = `<section class="card" id="card" data-blocks="${esc(JSON.stringify(cardBlocks))}">
<div class="c-top"><span>${esc(`${Number(today.slice(5, 7))}/${Number(today.slice(8, 10))} ${WD[weekdayOf(today)]}요일`)}</span><b id="c-time">${esc(kstTime())}</b></div>
<div id="c-now"></div><div id="c-next"></div>
${lunch?.menu?.length ? `<p class="c-line c-meal">급식 ${esc(lunch.menu.slice(0, 6).join(', '))}</p>` : ''}
${tasks.length ? `<p class="c-line c-task">할 일 ${tasks.length}개 · ${esc(tasks[0].title)}</p>` : ''}
${events.slice(0, 2).map((e) => `<p class="c-line c-event">${esc(e)}</p>`).join('')}
</section>`;
  // Non-class plans (학원, 저녁, 할 일 …) for a day, as compact rows.
  const plans = (/** @type {any} */ d) => (d?.blocks ?? [])
    .filter((/** @type {any} */ b) => b.start != null && b.end != null && !b.cancelled && b.kind !== 'lesson' && b.kind !== 'lunch' && b.kind !== 'external')
    .sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start);
  const planRows = (/** @type {any[]} */ list, live = false) => list.length
    ? `<ul class="rows">${list.map((b) => `<li style="--c:${colorOf(b)}"${live ? ` data-s="${b.start}" data-e="${b.end}"` : ''}><time>${hm(b.start)}</time><span>${esc(brief(b.title))}</span><small>${esc(KIND[b.kind] ?? '')}</small></li>`).join('')}</ul>`
    : '<p class="empty">없어요</p>';
  const firstLesson = (/** @type {any} */ d) => (d?.blocks ?? []).filter((/** @type {any} */ b) => b.kind === 'lesson' && !b.cancelled).sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start)[0];
  const nowBlocks = (todayDay?.blocks ?? []).filter((/** @type {any} */ b) => b.start != null && b.end != null && !b.cancelled && !b.completed && b.kind !== 'external')
    .sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start)
    .map((/** @type {any} */ b) => ({ t: b.kind === 'lesson' && b.period ? `${b.period}교시 ${b.title}` : String(b.title || ''), s: b.start, e: b.end, c: colorOf(b) }));
  const shownPeriods = periods.filter(hasLesson);
  const gridCell = (/** @type {any} */ d, /** @type {{ period: number, start: string, end: string }} */ p) => {
    const s0 = toMin(p.start);
    const e0 = toMin(p.end);
    const end = p === shownPeriods[shownPeriods.length - 1];
    const b = (d?.blocks ?? []).find((/** @type {any} */ x) => x.kind === 'lesson' && !x.cancelled && x.start < e0 && x.end > s0);
    if (!b) return `<div class="cell empty${d.date === today ? ' today' : ''}${end ? ' end' : ''}"></div>`;
    return `<div class="cell${b.changed ? ' changed' : ''}${d.date === today ? ' today' : ''}${end ? ' end' : ''}" style="--c:${colorOf(b)}" ${d.date === today ? `data-s="${s0}" data-e="${e0}"` : ''}><b>${esc(b.title)}</b>${b.changed ? '<i>변경</i>' : ''}</div>`;
  };
  const tomorrowDay = byDate.get(tomorrow);
  // A day in the grid can be tapped to see that day's plans; today is shown first.
  const dayList = schoolDays.some((d) => d.date === today) || !todayDay ? schoolDays : [...schoolDays, todayDay];
  const pick = dayList.some((d) => d.date === today) ? today : dayList[0]?.date;
  const tFirst = firstLesson(tomorrowDay);
  const title = '시간표';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${title}"><meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="theme-color" content="#f3f4f6" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#0b0d13" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" href="${SITE}/timetable-180.png?v=1"><link rel="apple-touch-icon" sizes="180x180" href="${SITE}/timetable-180.png?v=1"><link rel="apple-touch-icon" sizes="512x512" href="${SITE}/timetable-512.png?v=1"><link rel="icon" type="image/png" sizes="192x192" href="${SITE}/timetable-round-192.png?v=1"><link rel="manifest" href="${esc(manifestHref)}"><title>${title}</title><link rel="stylesheet" href="${SITE}/fonts/pretendard/pretendard.css">
<style>
:root{--bg:#f3f4f6;--card:#fff;--ink:#10131a;--muted:#6f7684;--line:rgba(20,30,60,.08);--accent:#2f62ea;--warn:#d9480f;--mix:#ffffff;
--glass:linear-gradient(140deg,rgba(255,255,255,.78),rgba(255,255,255,.5));--edge:inset 0 1px 0 rgba(255,255,255,.95),inset 0 0 0 1px rgba(255,255,255,.5);--drop:0 14px 34px -18px rgba(28,52,120,.32);--b1:rgba(86,140,255,.38);--b2:rgba(120,196,255,.3);--b3:rgba(150,160,255,.24)}
@media (prefers-color-scheme:dark){:root{--bg:#0d0e11;--card:#17191d;--ink:#f1f3f7;--muted:#98a0ae;--line:rgba(255,255,255,.09);--accent:#7fa2ff;--warn:#ffa36b;--mix:#171a22;
--glass:linear-gradient(140deg,rgba(255,255,255,.11),rgba(255,255,255,.05));--edge:inset 0 1px 0 rgba(255,255,255,.16),inset 0 0 0 1px rgba(255,255,255,.07);--drop:0 14px 34px -18px rgba(0,0,0,.7);--b1:rgba(60,100,230,.34);--b2:rgba(40,130,200,.22);--b3:rgba(100,90,220,.2)}}
*{box-sizing:border-box}html,body{margin:0;color:var(--ink);font:500 15px/1.4 "Pretendard Variable",Pretendard,-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo",sans-serif;font-feature-settings:"ss06","tnum";-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;-webkit-tap-highlight-color:transparent}
html{background:var(--bg)}
body{min-height:100vh;background:var(--bg)}
main{max-width:560px;margin:0 auto;padding:calc(18px + env(safe-area-inset-top)) 16px calc(96px + env(safe-area-inset-bottom))}
.now,.grid,.box,.dd,.chip{background:var(--card);box-shadow:0 0 0 1px var(--line)}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:12px;padding:2px 4px 16px}
header small{display:block;color:var(--muted);font-size:13px;font-weight:600;letter-spacing:-.01em}
header h1{margin:2px 0 0;font-size:34px;font-weight:800;letter-spacing:-.045em;line-height:1.08}header h1 em{font-style:normal;color:var(--accent);font-weight:700;font-size:.62em;letter-spacing:-.02em;margin-left:6px}
.dds{display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex:none}.dd{padding:5px 11px;border-radius:99px;color:var(--muted);font-weight:650;font-size:12px;white-space:nowrap}.dd b{color:var(--accent);font-weight:800;margin-left:5px}
.now{position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:14px;align-items:center;border-radius:18px;padding:18px 18px 16px 20px;overflow:hidden}
.now>*{position:relative;z-index:1}
.now .lbl{grid-column:1;justify-self:start;padding:3px 10px;border-radius:99px;background:color-mix(in srgb,var(--c,var(--accent)) 26%,var(--mix));font-size:12px;font-weight:800;color:color-mix(in srgb,var(--c,var(--accent)) 45%,var(--ink))}
.now .t{grid-column:1;font-size:27px;font-weight:800;letter-spacing:-.04em;margin-top:8px;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.now .sub{grid-column:1;display:flex;gap:10px;align-items:baseline;margin-top:3px;color:var(--muted);font-size:14px;font-weight:600}.now .sub b{color:var(--ink);font-weight:800}
.ring{grid-column:2;grid-row:1/span 3;width:64px;height:64px;border-radius:50%;display:grid;place-items:center;background:conic-gradient(var(--c,var(--accent)) calc(var(--p,0)*1%),color-mix(in srgb,var(--c,var(--accent)) 18%,transparent) 0);-webkit-mask:radial-gradient(closest-side,transparent 74%,#000 76%);mask:radial-gradient(closest-side,transparent 74%,#000 76%);transition:opacity .3s ease}
.now:not(.is-live) .ring{display:none}
.bar{display:none}
.nexts{grid-column:1/-1;display:flex;flex-direction:column;margin-top:14px;padding-top:4px;border-top:1px solid var(--line)}.nexts:empty{display:none}
.nexts span{position:relative;display:flex;gap:12px;align-items:baseline;padding:9px 0 0 16px;font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nexts span::before{content:'';position:absolute;left:2px;top:15px;width:7px;height:7px;border-radius:50%;background:color-mix(in srgb,var(--accent) 55%,var(--mix))}
.nexts span em{font-style:normal;flex:none;width:44px;color:var(--muted);font-weight:650}
.chips{display:flex;flex-direction:column;gap:6px;margin-top:10px}
.chip{display:block;max-width:100%;padding:10px 14px;border-radius:16px;color:var(--ink);font-size:13.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.chip::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--warn);margin-right:9px;vertical-align:1px}
.grid{display:grid;grid-template-columns:30px repeat(var(--n),minmax(0,1fr));gap:5px;margin-top:12px;border-radius:18px;padding:14px 12px 12px 6px}
.grid .h{text-align:center;font-size:12px;font-weight:650;color:var(--muted);padding:0 0 6px}.grid .h b{display:block;font-size:17px;font-weight:800;color:var(--ink);line-height:1.55;letter-spacing:-.03em}
.grid .h.today{color:var(--accent)}.grid .h.today b{width:fit-content;min-width:32px;margin:0 auto;padding:0 7px;border-radius:99px;background:var(--accent);color:#fff}
.grid .p{display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:13px;font-weight:800;color:var(--muted);line-height:1.2}.grid .p small{font-size:9px;font-weight:600;opacity:.75}
.cell{min-height:48px;border-radius:10px;background:color-mix(in srgb,var(--c) 26%,var(--card));display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:3px 2px;position:relative}
.cell b{font-size:13.5px;font-weight:700;line-height:1.15;letter-spacing:-.03em;word-break:keep-all;overflow-wrap:anywhere;color:color-mix(in srgb,var(--c) 30%,var(--ink))}.cell i{font-style:normal;font-size:9px;font-weight:800;color:var(--warn);margin-top:1px}
.cell.today{background:color-mix(in srgb,var(--c) 44%,var(--card))}.cell.today b{font-weight:800;color:var(--ink)}
.cell.empty{background:none;box-shadow:none}.cell.changed{box-shadow:inset 0 0 0 1.5px var(--warn)}
.cell.past{background:color-mix(in srgb,var(--c) 14%,var(--card))}.cell.past b{color:var(--muted);font-weight:650}
.cell.live{box-shadow:0 0 0 2px var(--accent)}.cell.live::after{content:'지금';position:absolute;top:-7px;right:-3px;padding:1px 6px;border-radius:99px;background:var(--accent);color:#fff;font-size:9px;font-weight:800}
@media (prefers-color-scheme:dark){.cell{background:color-mix(in srgb,var(--c) 30%,transparent);box-shadow:inset 0 0 0 1px rgba(255,255,255,.08)}.cell b{color:color-mix(in srgb,var(--c) 40%,#fff)}.cell.today{background:color-mix(in srgb,var(--c) 48%,transparent)}.cell.today b{color:#fff}}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px}.box{border-radius:18px;padding:15px 17px;min-width:0}.box.wide{grid-column:1/-1}
.box h2{margin:0 0 8px;font-size:13px;color:var(--muted);font-weight:700;letter-spacing:-.01em;display:flex;justify-content:space-between}.box h2 em{font-style:normal;color:var(--accent);font-weight:800}
.meal p{margin:0;font-size:14.5px;line-height:1.65;font-weight:600;word-break:keep-all}
.rows{list-style:none;margin:0;padding:0}.rows li{position:relative;display:grid;grid-template-columns:44px 1fr auto;gap:8px;align-items:center;padding:9px 0 9px 14px}.rows li+li{border-top:1px solid var(--line)}
.rows li::before{content:'';position:absolute;left:0;top:50%;width:8px;height:8px;margin-top:-4px;border-radius:50%;background:var(--c,var(--line));box-shadow:0 0 0 3px color-mix(in srgb,var(--c,transparent) 22%,transparent)}
.rows time{font-weight:650;font-size:13px;color:var(--muted)}.rows span{font-weight:700;letter-spacing:-.02em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rows small{color:var(--muted);font-size:11.5px}
.rows li.past{opacity:.42}.rows li.live span{color:var(--accent)}
.list{list-style:none;margin:0;padding:0}.list li{display:flex;justify-content:space-between;align-items:baseline;gap:8px;padding:8px 0;font-weight:650;font-size:14px;letter-spacing:-.02em}.list li span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.list li+li{border-top:1px solid var(--line)}
.list small{color:var(--muted);white-space:nowrap;font-weight:700;font-size:12px}.list .soon small{color:var(--warn)}.empty{color:var(--muted);margin:2px 0;font-size:13.5px}
footer{color:var(--muted);font-size:11.5px;text-align:center;margin-top:18px}
.tabs{position:fixed;left:50%;transform:translateX(-50%);width:min(270px,calc(100% - 32px));bottom:calc(12px + env(safe-area-inset-bottom));z-index:10;display:grid;grid-template-columns:1fr 1fr;gap:4px;padding:5px;border-radius:99px;isolation:isolate;background:linear-gradient(180deg,rgba(255,255,255,.2),rgba(255,255,255,.06));-webkit-backdrop-filter:blur(9px) saturate(2.2) brightness(1.06);backdrop-filter:blur(9px) saturate(2.2) brightness(1.06);box-shadow:inset 0 1.5px 1px rgba(255,255,255,.95),inset 0 -1.5px 1px rgba(255,255,255,.35),inset 1px 0 1px rgba(255,255,255,.4),inset -1px 0 1px rgba(255,255,255,.4),inset 0 0 0 .5px rgba(255,255,255,.5),0 1px 2px rgba(20,40,100,.1),0 18px 40px -14px rgba(20,40,100,.45);transition:transform .35s cubic-bezier(.32,.72,0,1),opacity .25s ease}
.tabs::before{content:'';position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:-1;background:radial-gradient(120% 80% at 50% -30%,rgba(255,255,255,.55),transparent 60%),radial-gradient(90% 60% at 50% 130%,rgba(255,255,255,.28),transparent 70%)}
.lens{position:absolute;z-index:0;top:5px;bottom:5px;left:5px;width:calc(50% - 7px);border-radius:99px;pointer-events:none;background:linear-gradient(180deg,rgba(255,255,255,.7),rgba(255,255,255,.36));-webkit-backdrop-filter:blur(6px) saturate(1.8) brightness(1.14);backdrop-filter:blur(6px) saturate(1.8) brightness(1.14);box-shadow:inset 0 1.5px 1px #fff,inset 0 -1px 1px rgba(255,255,255,.5),inset 0 0 0 .5px rgba(255,255,255,.7),0 6px 16px -8px rgba(20,40,100,.4),0 1px 3px rgba(20,40,100,.1);transition:transform .5s cubic-bezier(.3,1.35,.5,1)}
.tabs[data-on=scan] .lens{transform:translateX(calc(100% + 4px))}
.tabs.moving .lens{animation:lens .5s cubic-bezier(.32,.72,0,1)}
@keyframes lens{0%,100%{scale:1 1}40%{scale:1.16 .88}}
.tabs a{position:relative;z-index:1;display:flex;align-items:center;justify-content:center;gap:7px;min-height:46px;border-radius:99px;color:color-mix(in srgb,var(--ink) 62%,transparent);text-decoration:none;font-size:14.5px;font-weight:700;letter-spacing:-.02em;transition:color .25s ease,transform .3s cubic-bezier(.32,1.15,.6,1)}
.tabs a svg{width:20px;height:20px}.tabs a:active{transform:scale(.93)}
.tabs a.on{color:var(--accent)}
@media (prefers-color-scheme:dark){.tabs{background:linear-gradient(180deg,rgba(255,255,255,.14),rgba(255,255,255,.05));box-shadow:inset 0 1.5px 1px rgba(255,255,255,.3),inset 0 -1px 1px rgba(255,255,255,.08),inset 0 0 0 .5px rgba(255,255,255,.16),0 18px 40px -14px rgba(0,0,0,.8)}.tabs::before{opacity:.25}.lens{background:linear-gradient(180deg,rgba(255,255,255,.24),rgba(255,255,255,.1));box-shadow:inset 0 1.5px 1px rgba(255,255,255,.35),inset 0 0 0 .5px rgba(255,255,255,.2),0 6px 16px -8px rgba(0,0,0,.6)}}
@media (prefers-reduced-motion:reduce){.lens{transition:none}.tabs.moving .lens{animation:none}}


.scan-pane{position:fixed;inset:0;z-index:9;background:var(--bg);opacity:0;transform:translateY(16px);transition:opacity .3s cubic-bezier(.32,.72,0,1),transform .38s cubic-bezier(.32,.72,0,1)}
.scan-pane.in{opacity:1;transform:none}
body.pane-overlay .scan-pane{z-index:11}
body.pane-overlay .tabs{transform:translate(-50%,140%);opacity:0;pointer-events:none}
.scan-pane iframe{width:100%;height:100%;border:0;display:block;background:var(--bg)}
body.scanning{overflow:hidden}
header small{display:none}header{align-items:center;padding:4px 6px 16px}header h1 em{color:var(--muted)}
.dd{background:none;box-shadow:none;padding:0;font-size:13px}
.now{display:block;background:#2f62ea;box-shadow:none;border-radius:22px;padding:18px 20px 20px;color:#fff}
.now .lbl{display:inline-block;background:rgba(255,255,255,.2);color:#fff}
.now .t{font-size:30px;margin-top:10px}.now .sub{color:rgba(255,255,255,.76)}.now .sub b{color:#fff}
.ring{display:none!important}
.bar{display:block;height:4px;margin-top:14px;border-radius:2px;background:rgba(255,255,255,.26);overflow:hidden}.bar i{display:block;height:100%;border-radius:2px;background:#fff;transition:width .6s ease}.now:not(.is-live) .bar{opacity:.7}
.nexts{border-top:1px solid rgba(255,255,255,.22)}.nexts span{padding:9px 0 0;color:#fff;font-weight:600}.nexts span::before{display:none}.nexts span em{color:rgba(255,255,255,.7)}
.grid{gap:0;margin-top:14px;border-radius:20px;padding:10px 10px 10px 6px;grid-template-columns:34px repeat(var(--n),minmax(0,1fr))}
.grid .h{padding:8px 0 6px}.grid .h b{line-height:1.4}
.grid .h.today{border-radius:12px 12px 0 0;background:color-mix(in srgb,var(--accent) 10%,var(--card))}.grid .h.today b{min-width:0;padding:0;background:none;color:var(--accent)}
.grid .p{border-top:1px solid var(--line)}
.cell{min-height:44px;border-radius:0;background:none;box-shadow:none;border-top:1px solid var(--line)}
.cell b{color:var(--ink);font-weight:600}.cell i{position:absolute;top:5px;right:5px;width:5px;height:5px;margin:0;border-radius:50%;background:var(--warn);font-size:0}
.cell.today,.cell.today.past{background:color-mix(in srgb,var(--accent) 10%,var(--card))}.cell.today b{font-weight:750}.cell.today.end{border-radius:0 0 12px 12px}
.cell.empty{border-top:1px solid var(--line)}.cell.changed{box-shadow:none}
.cell.past{background:none}.cell.past b{color:var(--muted);font-weight:500}
.cell.live,.cell.today.live{box-shadow:none;background:color-mix(in srgb,var(--accent) 10%,var(--card))}.cell.live::before{content:'';position:absolute;inset:4px 3px;border-radius:9px;background:#2f62ea}.cell.live b{position:relative;color:#fff}.cell.live::after{display:none}
.cards{grid-template-columns:1fr;gap:22px;margin-top:24px}
.box,.box.wide{grid-column:auto;background:none;box-shadow:none;border-radius:0;padding:0}.box h2{padding:0 6px;margin-bottom:8px}
.box .rows,.box>.list,.box.meal>p{background:var(--card);box-shadow:0 0 0 1px var(--line);border-radius:16px;padding:4px 16px}.box.meal>p{padding:13px 16px}
.box>.empty{padding:0 6px}
.rows li{grid-template-columns:48px 1fr;padding:11px 0 11px 13px}.rows li::before{width:3px;height:22px;margin-top:-11px;border-radius:2px;box-shadow:none}.rows small{display:none}.rows time{font-size:14px;color:var(--ink)}
.list li{padding:11px 0}.list li+li{border-top:1px solid var(--line)}
.grid button.h{appearance:none;border:0;background:none;font:inherit;color:var(--muted);cursor:pointer;-webkit-tap-highlight-color:transparent}
.grid .h b{display:inline-block;min-width:30px;margin-top:2px;padding:1px 6px;border-radius:9px;transition:background .18s ease,color .18s ease}
.grid .h.sel b{background:var(--ink);color:var(--card)}.grid .h.today.sel b{background:#2f62ea;color:#fff;padding:1px 6px}
.grid .h b{display:block;width:max-content;margin-left:auto;margin-right:auto}
.now .t{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere;font-size:26px;line-height:1.2}
.dpop{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;background:rgba(0,0,0,.7);-webkit-backdrop-filter:blur(22px) saturate(140%);backdrop-filter:blur(22px) saturate(140%);animation:dpDim .22s ease both;transition:opacity .3s ease;will-change:opacity}.dpop.out{opacity:0}
.dpop-in{display:grid;justify-items:center;gap:8px;color:#fff;text-align:center;max-width:min(360px,calc(100vw - 48px))}.dpop svg{width:168px;height:168px;margin-bottom:14px;overflow:visible;will-change:transform;animation:dpGlyph .5s cubic-bezier(.2,1.15,.35,1) both}
.dpop .r{fill:var(--pc)}
.dpop .d{fill:none;stroke:#fff;stroke-width:7;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:1;stroke-dashoffset:1;animation:dpTick .4s .32s cubic-bezier(.65,0,.35,1) forwards}.dpop .l{animation-delay:.55s}.dpop .f{animation:dpTick .4s .32s cubic-bezier(.65,0,.35,1) forwards,dpFill .2s .7s ease forwards}
.dpop b{font-size:26px;font-weight:700;letter-spacing:-.02em;animation:dpText .45s .42s cubic-bezier(.16,1,.3,1) both}.dpop p{margin:0;font-size:16px;color:rgba(255,255,255,.7);animation:dpText .45s .5s cubic-bezier(.16,1,.3,1) both}
@keyframes dpDim{from{opacity:0}}@keyframes dpGlyph{from{transform:translate3d(0,0,0) scale(.2);opacity:0}30%{opacity:1}to{transform:translate3d(0,0,0) scale(1);opacity:1}}@keyframes dpTick{to{stroke-dashoffset:0}}@keyframes dpFill{to{fill:#fff}}@keyframes dpText{from{opacity:0;transform:translate3d(0,10px,0)}}
.sup{margin-top:10px}.sup .list li span{display:flex;align-items:center;gap:10px;font-weight:600}
.sup .list li i{width:18px;height:18px;border-radius:50%;box-shadow:inset 0 0 0 2px var(--accent);flex:none}
.sup .list li.ok span{color:var(--muted);text-decoration:line-through;font-weight:500}.sup .list li.ok i{background:var(--accent);box-shadow:none}
.sup .list>li{display:block}.sup-row{display:grid;grid-template-columns:1fr;gap:2px}.sup-row small{color:var(--muted);padding-left:28px;font-size:13px}
.sup .list li span{white-space:normal;overflow:visible;text-overflow:clip;align-items:flex-start;line-height:1.35;word-break:keep-all;overflow-wrap:anywhere}.sup .list li span i{margin-top:1px}
.sup-items{list-style:none;margin:6px 0 0 28px;padding:0;display:grid;gap:4px}.sup .sup-items li{display:grid;gap:1px;font-size:14px;padding:0;border:0;line-height:1.35}
.sup-items li b{font-weight:500;white-space:normal;word-break:keep-all;overflow-wrap:anywhere}.sup-items li small{color:var(--muted);font-size:12.5px}.sup-items li.ok b{color:var(--muted);text-decoration:line-through}
</style></head><body><main>
<header><div><small>${esc(today < monday ? '다음 주 시간표' : '이번 주 시간표')}</small><h1>${esc(`${Number(today.slice(5, 7))}월 ${Number(today.slice(8, 10))}일`)}<em>${WD[weekdayOf(today)]}요일</em></h1></div>
${ddays.length ? `<div class="dds">${ddays.map((d) => `<span class="dd">${esc(d.title)}<b>D-${dleft(d.date) || 'DAY'}</b></span>`).join('')}</div>` : ''}</header>
<section class="now" id="now" data-blocks="${esc(JSON.stringify(nowBlocks))}" data-tom="${tFirst ? esc(JSON.stringify({ t: brief(tFirst.title), s: tFirst.start, e: tFirst.end })) : ''}"><div class="lbl" id="n-lbl">오늘</div><div class="t" id="n-t">일정이 없어요</div><div class="sub"><b id="n-left"></b><span id="n-range"></span></div><div class="ring" aria-hidden="true"></div><div class="bar"><i id="n-bar"></i></div><div class="nexts" id="n-next"></div></section>
${(todayDay?.allDay ?? []).filter((/** @type {any} */ b) => !b.cancelled).length ? `<div class="chips">${(todayDay?.allDay ?? []).filter((/** @type {any} */ b) => !b.cancelled).map((/** @type {any} */ b) => `<span class="chip">${esc(brief(b.title))}</span>`).join('')}</div>` : ''}
${bring.length ? `<section class="box wide sup"><h2>${bringDay === today ? '오늘' : bringDay === tomorrow ? '내일' : esc(md(bringDay))} 준비물 <em>${bring.filter((/** @type {any} */ x) => !x.packed).length || ''}</em></h2><ul class="list">${bring.map((/** @type {any} */ x) => {
      const why = [x.subject, x.academy].filter(Boolean).join(' · ');
      const items = (x.items ?? []).map((/** @type {any} */ it) => `<li class="${it.packed ? 'ok' : ''}"><b>${esc(it.name)}</b>${it.location ? `<small>${esc(it.location)}</small>` : ''}</li>`).join('');
      return `<li class="${x.packed ? 'ok' : ''}"><div class="sup-row"><span><i aria-hidden="true"></i>${esc(x.title || (x.items?.[0]?.name ?? ''))}</span><small>${x.packed ? '챙김' : esc(why)}</small></div>${items ? `<ul class="sup-items">${items}</ul>` : ''}</li>`;
    }).join('')}</ul></section>` : ''}
${shownPeriods.length ? `<section class="grid" style="--n:${schoolDays.length}"><div></div>${schoolDays.map((d) => `<button type="button" class="h${d.date === today ? ' today' : ''}${d.date === pick ? ' sel' : ''}" data-day="${d.date}">${WD[d.weekday]}<b>${Number(d.date.slice(8))}</b></button>`).join('')}
${shownPeriods.map((p) => `<div class="p">${p.period}<small>${esc(p.start)}</small></div>${schoolDays.map((d) => gridCell(d, p)).join('')}`).join('')}</section>` : ''}
<div class="cards">
${lunch?.menu?.length ? `<section class="box meal wide"><h2>오늘 급식</h2><p>${esc(lunch.menu.join(' · '))}</p></section>` : ''}
<section class="box wide" id="dayBox">${dayList.map((d) => `<div data-day="${d.date}"${d.date === pick ? '' : ' hidden'}><h2>${d.date === today ? '오늘 일정' : `${esc(md(d.date))} 일정`} <em>${plans(d).length || ''}</em></h2>${planRows(plans(d), d.date === today)}</div>`).join('')}</section>
${mats.items.length ? `<section class="box wide"><h2>오늘 할 분량</h2><ul class="list">${mats.items.slice(0, 5).map((x) => `<li${x.plan.late ? ' class="soon"' : ''}><span>${esc(x.title)}</span><small>${x.plan.leftToday ? `${x.plan.leftToday}${esc(x.plan.unit)} 남음` : '오늘 분량 끝'} · ${x.plan.done}/${x.plan.total}</small></li>`).join('')}</ul></section>` : ''}
<section class="box"><h2>할 일 <em>${tasks.length || ''}</em></h2>${tasks.length ? `<ul class="list">${tasks.slice(0, 6).map((t) => `<li${t.due_date < today ? ' class="soon"' : ''}><span>${esc(brief(t.title))}</span><small>${t.due_date < today ? '밀림' : t.start_time ? esc(String(t.start_time).slice(0, 5)) : ''}</small></li>`).join('')}</ul>` : '<p class="empty">다 했어요</p>'}</section>
<section class="box"><h2>마감</h2>${due.length ? `<ul class="list">${due.slice(0, 5).map((a) => `<li${dleft(a.deadline) <= 3 ? ' class="soon"' : ''}><span>${esc(a.title)}</span><small>D-${dleft(a.deadline) || 'DAY'}</small></li>`).join('')}</ul>` : '<p class="empty">3주 안에 없어요</p>'}</section>
<section class="box wide"><h2>내일 · ${esc(md(tomorrow))}</h2>${tFirst ? `<p class="empty" style="margin-bottom:6px">첫 수업 ${hm(tFirst.start)} ${esc(tFirst.title)}</p>` : ''}${planRows(plans(tomorrowDay))}</section>
</div>
<footer>${esc(kstTime())} 기준</footer>
</main>
<div class="scan-pane" id="scanPane" hidden></div>
<nav class="tabs" aria-label="아래 메뉴" data-on="week"><i class="lens" aria-hidden="true"></i>
<a class="on" href="" aria-current="page" data-tab="week"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>시간표</a>
<a href="${esc(scanHref)}" data-tab="scan"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10"/></svg>스캔</a>
</nav><script>
(function(){var pane=document.getElementById('scanPane');var tabs=document.querySelectorAll('.tabs a[data-tab]');var scanUrl=document.querySelector('.tabs a[data-tab=scan]').href;var frame=null,want=false;
function cam(on){if(frame&&frame.contentWindow)frame.contentWindow.postMessage({type:'infotype:cam',on:on},location.origin);}
function make(){if(frame)return;frame=document.createElement('iframe');frame.src=scanUrl+(scanUrl.indexOf('?')<0?'?':'&')+'embed=1&idle=1';frame.allow='camera; microphone; autoplay; clipboard-write; accelerometer; gyroscope';frame.title='스캔';pane.appendChild(frame);}
var bar=document.querySelector('.tabs');function show(t){if(bar.dataset.on!==t){bar.dataset.on=t;bar.classList.remove('moving');void bar.offsetWidth;bar.classList.add('moving');}tabs.forEach(function(a){var on=a.dataset.tab===t;a.classList.toggle('on',on);if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
if(t==='scan'){make();want=true;pane.hidden=false;requestAnimationFrame(function(){pane.classList.add('in');});document.body.classList.add('scanning');cam(true);}
else{want=false;cam(false);pane.classList.remove('in');document.body.classList.remove('scanning');document.body.classList.remove('pane-overlay');setTimeout(function(){if(!pane.classList.contains('in'))pane.hidden=true;},320);}}
tabs.forEach(function(a){a.addEventListener('click',function(e){e.preventDefault();show(a.dataset.tab);});});
window.addEventListener('message',function(e){if(e.origin!==location.origin)return;var d=e.data;if(d==='infotype:week')show('week');if(d&&d.type==='infotype:ready')cam(want);if(d&&d.type==='infotype:overlay')document.body.classList.toggle('pane-overlay',!!d.open&&want);});
var idle=window.requestIdleCallback||function(f){return setTimeout(f,1200);};idle(function(){pane.hidden=true;make();});
document.addEventListener('visibilitychange',function(){if(document.hidden)cam(false);else if(want)cam(true);});
})();
</script><script>
(function(){var box=document.getElementById('now');var B=[];try{B=JSON.parse(box.dataset.blocks||'[]')}catch(e){}
var hm=function(m){m=((m%1440)+1440)%1440;return String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0')};
var $=function(id){return document.getElementById(id)};
function tick(){var d=new Date(Date.now()+9*3600e3);var m=d.getUTCHours()*60+d.getUTCMinutes()+d.getUTCSeconds()/60;
var cur=B.find(function(b){return b.s<=m&&m<b.e});var next=B.filter(function(b){return b.s>m});box.classList.toggle('is-live',!!cur);
if(cur){box.style.setProperty('--c',cur.c);$('n-lbl').textContent='지금';$('n-t').textContent=cur.t;$('n-range').textContent=hm(cur.s)+' – '+hm(cur.e);$('n-left').textContent=Math.ceil(cur.e-m)+'분 남음';$('n-bar').style.width=Math.round((m-cur.s)/(cur.e-cur.s)*100)+'%';box.style.setProperty('--p',Math.round((m-cur.s)/(cur.e-cur.s)*100));}
else if(next.length){var n=next[0];box.style.setProperty('--c',n.c);$('n-lbl').textContent='다음';$('n-t').textContent=n.t;$('n-range').textContent=hm(n.s)+' – '+hm(n.e);var r=Math.ceil(n.s-m);$('n-left').textContent=(r>=60?Math.floor(r/60)+'시간 ':'')+(r%60)+'분 뒤';var pe=B.filter(function(b){return b.e<=m}).reduce(function(a,b){return Math.max(a,b.e)},n.s-120);$('n-bar').style.width=Math.max(0,Math.min(100,Math.round((m-pe)/Math.max(1,n.s-pe)*100)))+'%';}
else{var T=null;try{T=JSON.parse(box.dataset.tom||'null')}catch(e){}if(T){$('n-lbl').textContent='내일 첫 수업';$('n-t').textContent=T.t;$('n-left').textContent=hm(T.s);$('n-range').textContent=' – '+hm(T.e);}else{$('n-lbl').textContent='오늘';$('n-t').textContent='남은 일정이 없어요';$('n-range').textContent='';$('n-left').textContent='';}}
$('n-next').innerHTML=next.slice(cur?0:1,cur?3:4).map(function(b){return '<span><em>'+hm(b.s)+'</em>'+b.t.replace(/[<>&]/g,'')+'</span>'}).join('');
document.querySelectorAll('[data-s][data-e]').forEach(function(el){if(el===box)return;var s=+el.dataset.s,e=+el.dataset.e;el.classList.toggle('live',s<=m&&m<e);el.classList.toggle('past',e<=m);});}
tick();setInterval(tick,15000);window.__weekBlocks=function(){box=document.getElementById('now');try{B=JSON.parse(box.dataset.blocks||'[]')}catch(e){B=[]}tick();};
document.addEventListener('click',function(ev){var h=ev.target.closest&&ev.target.closest('.grid .h[data-day]');if(!h)return;var day=h.dataset.day;document.querySelectorAll('.grid .h').forEach(function(x){x.classList.toggle('sel',x===h)});document.querySelectorAll('#dayBox>[data-day]').forEach(function(x){x.hidden=x.dataset.day!==day});$('dayBox').scrollIntoView({block:'nearest',behavior:'smooth'});});
// 스캔을 누르기 전에 미리: 스캔 화면 파일을 받아 두고 서버도 깨워 둬요 (누르면 바로 열려요).
var warm=function(){try{fetch('/scan-prefetch.json').then(function(r){return r.ok?r.json():[]}).then(function(l){l.forEach(function(u,i){setTimeout(function(){fetch(u).catch(function(){})},i*40)})}).catch(function(){});
var sl=document.querySelector('.tabs a[href*="/s/"]');if(sl){var tk=sl.getAttribute('href').split('/s/')[1];fetch('/calendar/feed/'+tk+'.scan',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"active"}'}).catch(function(){});}}catch(e){}};
if(document.readyState==='complete')setTimeout(warm,300);else addEventListener('load',function(){setTimeout(warm,300)});var loaded=Date.now();addEventListener('message',function(e){if(e.origin!==location.origin||!e.data||e.data.type!=='infotype:face-down')return;var c=document.getElementById('faceDown');if(e.data.on&&!c){c=document.createElement('div');c.id='faceDown';c.style.cssText='position:fixed;inset:0;z-index:2147483647;background:#000';document.body.appendChild(c);}else if(!e.data.on&&c)c.remove();});
function refresh(){loaded=Date.now();fetch(location.href,{cache:'no-store'}).then(function(r){return r.ok?r.text():null}).then(function(t){if(!t)return;var doc=new DOMParser().parseFromString(t,'text/html');['header','#now','.grid','.cards'].forEach(function(q){var a=document.querySelector(q),b=doc.querySelector(q);if(a&&b)a.replaceWith(document.importNode(b,true));});if(window.__weekBlocks)window.__weekBlocks();}).catch(function(){});}
// 다른 기기(패드, 앱)에서 시작, 완료, 제출하면 이 화면에도 같은 완료 화면이 떠요 (스캔 탭을 열면 그 안에서 떠요).
(function(){var sl=document.querySelector('.tabs a[href*="/s/"]');if(!sl||typeof EventSource==='undefined')return;var tk=sl.getAttribute('href').split('/s/')[1];
var META={start:['공부 시작','#0a84ff','<path class="d f" d="M42 34 L66 50 L42 66 Z"/>'],done:['완료','#34c759','<path class="d" d="M31 52 L44 64 L70 37"/>'],homework:['숙제 완료','#af52de','<path class="d" d="M26 34c8-3 16-3 24 2 8-5 16-5 24-2v32c-8-3-16-3-24 2-8-5-16-5-24-2Z"/><path class="d l" d="M50 36v32"/>'],assign:['숙제 기록','#ff9500','<path class="d" d="M32 66 L34 58 L60 32 L68 40 L42 66 Z"/><path class="d l" d="M30 74h40"/>'],submit:['제출 완료','#30b0c7','<path class="d" d="M30 50 L70 32 L58 70 L48 54 Z"/><path class="d l" d="M48 54 L70 32"/>']};
var seen={},es=null,hideT=0;function show(ev){if(!ev||seen[ev.event_key])return;seen[ev.event_key]=1;if(document.body.classList.contains('scanning'))return;var m=META[ev.kind==='pack'?'submit':ev.kind];if(!m)return;var old=document.getElementById('dpop');if(old)old.remove();
var d=document.createElement('div');d.id='dpop';d.className='dpop';d.style.setProperty('--pc',m[1]);d.innerHTML='<div class="dpop-in"><svg viewBox="0 0 100 100"><circle class="r" cx="50" cy="50" r="40"/>'+m[2].replace(/<path /g,'<path pathLength="1" ')+'</svg><b></b><p></p></div>';d.querySelector('b').textContent=m[0];d.querySelector('p').textContent=ev.title||'';d.onclick=function(){d.remove()};document.body.appendChild(d);clearTimeout(hideT);hideT=setTimeout(function(){d.classList.add('out');setTimeout(function(){d.remove()},300)},3200);}
function open(){if(es||document.hidden)return;es=new EventSource('/calendar/feed/'+tk+'.events');es.onmessage=function(e){try{var x=JSON.parse(e.data);if(x.type==='animation'&&x.event&&x.event.kind!=='pause')show(x.event);}catch(_){}};}
function close(){if(es){es.close();es=null;}}open();document.addEventListener('visibilitychange',function(){document.hidden?close():open();});})();
document.addEventListener('visibilitychange',function(){if(!document.hidden&&Date.now()-loaded>5*60e3)refresh();});setInterval(function(){if(!document.hidden&&Date.now()-loaded>10*60e3)refresh();},60e3);})();
</script></body></html>`;
}
