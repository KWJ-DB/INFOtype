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
const KIND_COLOR = /** @type {Record<string, string>} */ ({ lunch: '#d7b77c', meal: '#d7b77c', trip: '#9aa1ab', task: '#2f7be5', recurring: '#f08c2e', change: '#b6a4d8', session: '#d6a1b6', assessment: '#d9a099' });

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
    many(`SELECT title, due_date::text AS due_date, start_time FROM tasks WHERE user_id=$1 AND completed=false AND due_date <= $2 AND due_date >= $3 ORDER BY due_date, start_time NULLS LAST LIMIT 12`, [userId, today, addDays(today, -14)]),
    many(`SELECT title, subject, kind, deadline::text AS deadline FROM assessments WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2 AND $3 ORDER BY deadline LIMIT 6`, [userId, today, addDays(today, 21)]),
    many(`SELECT title, date::text AS date FROM ddays WHERE user_id=$1 AND date >= $2 ORDER BY pinned DESC, date LIMIT 2`, [userId, today]).catch(() => []),
    suppliesFor(userId, bringDay).catch(() => []),
    import('../routes/materials.js').then((m) => m.todayPlans(userId)).catch(() => ({ items: [] })),
  ]);
  const days = /** @type {any[]} */ (week.days);
  const byDate = new Map(days.map((d) => [d.date, d]));
  const settings = /** @type {any} */ (week.settings);
  const subjects = /** @type {string[]} */ (settings.subjects || []);
  const colorOf = (/** @type {any} */ b) => (b.kind === 'lesson' ? subjectColor(subjects, String(b.title || '')) : KIND_COLOR[b.kind] || '#9aa1ab');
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
  const planRows = (/** @type {any[]} */ list) => list.length
    ? `<ul class="rows">${list.map((b) => `<li style="--c:${colorOf(b)}" data-s="${b.start}" data-e="${b.end}"><time>${hm(b.start)}</time><span>${esc(b.title)}</span><small>${esc(KIND[b.kind] ?? '')}</small></li>`).join('')}</ul>`
    : '<p class="empty">없어요</p>';
  const firstLesson = (/** @type {any} */ d) => (d?.blocks ?? []).filter((/** @type {any} */ b) => b.kind === 'lesson' && !b.cancelled).sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start)[0];
  const nowBlocks = (todayDay?.blocks ?? []).filter((/** @type {any} */ b) => b.start != null && b.end != null && !b.cancelled && !b.completed && b.kind !== 'external')
    .sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start)
    .map((/** @type {any} */ b) => ({ t: b.kind === 'lesson' && b.period ? `${b.period}교시 ${b.title}` : String(b.title || ''), s: b.start, e: b.end, c: colorOf(b) }));
  const shownPeriods = periods.filter(hasLesson);
  const gridCell = (/** @type {any} */ d, /** @type {{ period: number, start: string, end: string }} */ p) => {
    const s0 = toMin(p.start);
    const e0 = toMin(p.end);
    const b = (d?.blocks ?? []).find((/** @type {any} */ x) => x.kind === 'lesson' && !x.cancelled && x.start < e0 && x.end > s0);
    if (!b) return `<div class="cell empty${d.date === today ? ' today' : ''}"></div>`;
    return `<div class="cell${b.changed ? ' changed' : ''}${d.date === today ? ' today' : ''}" style="--c:${colorOf(b)}" ${d.date === today ? `data-s="${s0}" data-e="${e0}"` : ''}><b>${esc(b.title)}</b>${b.changed ? '<i>변경</i>' : ''}</div>`;
  };
  const tomorrowDay = byDate.get(tomorrow);
  const tFirst = firstLesson(tomorrowDay);
  const title = '시간표';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${title}"><meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="theme-color" content="#f4f5f9" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#121316" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" href="${SITE}/timetable-180.png?v=1"><link rel="apple-touch-icon" sizes="180x180" href="${SITE}/timetable-180.png?v=1"><link rel="apple-touch-icon" sizes="512x512" href="${SITE}/timetable-512.png?v=1"><link rel="icon" type="image/png" sizes="192x192" href="${SITE}/timetable-round-192.png?v=1"><link rel="manifest" href="${esc(manifestHref)}"><title>${title}</title>
<style>
:root{--bg:#f4f5f9;--card:#fff;--ink:#191c24;--muted:#7a808c;--line:#e9ebf0;--accent:#3563e9;--soft:#e8eefd;--warn:#d9480f;--warn-soft:#fff0e6;--mix:#ffffff}
@media (prefers-color-scheme:dark){:root{--bg:#121316;--card:#1c1e23;--ink:#eef0f3;--muted:#9097a3;--line:#2a2d33;--accent:#7c9cff;--soft:#1e2a4d;--warn:#ffa36b;--warn-soft:#3a2617;--mix:#1c1e23}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink);font:500 15px/1.4 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Pretendard",sans-serif;-webkit-text-size-adjust:100%}
main{max-width:640px;margin:0 auto;padding:calc(12px + env(safe-area-inset-top)) 14px calc(28px + env(safe-area-inset-bottom))}
header{display:flex;justify-content:space-between;align-items:flex-end;gap:10px;padding:6px 2px 12px}
header small{display:block;color:var(--muted);font-size:13px;font-weight:600}header h1{margin:2px 0 0;font-size:27px;letter-spacing:-.03em;line-height:1.15}
.dds{display:flex;flex-direction:column;align-items:flex-end;gap:4px}.dd{padding:3px 10px;border-radius:999px;background:var(--soft);color:var(--accent);font-weight:800;font-size:12.5px;white-space:nowrap}
.now{position:relative;border-radius:22px;padding:16px 18px;background:color-mix(in srgb,var(--c,#9aa1ab) 30%,var(--mix));overflow:hidden}
.now .lbl{font-size:13px;font-weight:800;color:color-mix(in srgb,var(--c,#9aa1ab) 70%,var(--ink))}.now .t{font-size:26px;font-weight:800;letter-spacing:-.03em;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.now .sub{display:flex;justify-content:space-between;margin-top:6px;color:var(--muted);font-size:13.5px;font-weight:600;font-variant-numeric:tabular-nums}.now .sub b{color:var(--ink)}
.bar{height:8px;border-radius:99px;background:color-mix(in srgb,var(--c,#9aa1ab) 25%,transparent);margin-top:10px;overflow:hidden}.bar i{display:block;height:100%;width:0;background:var(--c,#9aa1ab);border-radius:99px}
.nexts{display:flex;gap:6px;margin-top:10px;overflow:hidden}.nexts span{flex:none;padding:4px 10px;border-radius:999px;background:var(--card);font-size:12.5px;font-weight:700;white-space:nowrap}.nexts span em{font-style:normal;color:var(--muted);margin-right:4px;font-variant-numeric:tabular-nums}
.grid{display:grid;grid-template-columns:26px repeat(var(--n),minmax(0,1fr));gap:5px;margin-top:14px;background:var(--card);border-radius:22px;padding:12px 10px 10px}
.grid .h{text-align:center;font-size:12.5px;font-weight:800;color:var(--muted);padding:2px 0 4px}.grid .h b{display:block;font-size:15px;color:var(--ink)}
.grid .h.today b{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;background:var(--accent);color:#fff;margin-top:2px}.grid .h.today{color:var(--accent)}
.grid .p{display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:13px;font-weight:800;color:var(--muted)}.grid .p small{font-size:9.5px;font-weight:600;font-variant-numeric:tabular-nums}
.cell{min-height:50px;border-radius:12px;background:color-mix(in srgb,var(--c) 34%,var(--mix));display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:4px 2px;position:relative}
.cell b{font-size:13.5px;font-weight:800;line-height:1.15;word-break:keep-all;overflow-wrap:anywhere}.cell i{font-style:normal;font-size:9.5px;font-weight:800;color:var(--warn)}
.cell.empty{background:transparent;border:1.5px dashed var(--line)}.cell.changed{box-shadow:inset 0 0 0 2px var(--warn)}
.cell.past{opacity:.45}.cell.live{box-shadow:0 0 0 2.5px var(--accent);transform:scale(1.03)}.cell.live::after{content:'지금';position:absolute;top:-8px;right:-4px;padding:1px 6px;border-radius:99px;background:var(--accent);color:#fff;font-size:9.5px;font-weight:800}
.cards{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:12px}.box{background:var(--card);border-radius:20px;padding:13px 14px}.box.wide{grid-column:1/-1}
.box h2{margin:0 0 8px;font-size:13.5px;color:var(--muted);font-weight:800;display:flex;justify-content:space-between}.box h2 em{font-style:normal;color:var(--accent)}
.meal{background:color-mix(in srgb,#ffcf3f 22%,var(--card))}.meal p{margin:0;font-size:14px;line-height:1.55;font-weight:600}
.rows{list-style:none;margin:0;padding:0}.rows li{display:grid;grid-template-columns:46px 1fr auto;gap:8px;align-items:center;padding:7px 0 7px 9px;border-left:3px solid var(--c,var(--line));margin:3px 0}
.rows time{font-weight:800;font-size:13px;font-variant-numeric:tabular-nums}.rows span{font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.rows small{color:var(--muted);font-size:11.5px}
.rows li.past{opacity:.45}.list{list-style:none;margin:0;padding:0}.list li{display:flex;justify-content:space-between;gap:8px;padding:6px 0;font-weight:650;font-size:14px}.list li+li{border-top:1px solid var(--line)}
.list small{color:var(--muted);white-space:nowrap;font-weight:700}.list .soon small{color:var(--warn)}.empty{color:var(--muted);margin:2px 0;font-size:13.5px}
.chip{display:inline-block;margin:0 6px 6px 0;padding:3px 9px;border-radius:999px;background:var(--warn-soft);color:var(--warn);font-size:12.5px;font-weight:800}
footer{color:var(--muted);font-size:12px;text-align:center;margin-top:16px}
main{padding-bottom:calc(96px + env(safe-area-inset-bottom))}
.tabs{position:fixed;left:0;right:0;bottom:0;z-index:10;display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:8px 14px calc(8px + env(safe-area-inset-bottom));background:color-mix(in srgb,var(--card) 88%,transparent);-webkit-backdrop-filter:blur(16px);backdrop-filter:blur(16px);border-top:1px solid var(--line)}
.tabs a{display:flex;flex-direction:column;align-items:center;gap:2px;padding:6px 0;border-radius:14px;color:var(--muted);text-decoration:none;font-size:12px;font-weight:700}
.tabs a svg{width:24px;height:24px}.tabs a.on{color:var(--accent);background:var(--soft)}

/* Apple-style Liquid Glass: floating glass tab bar, soft glass cards (same look as the app) */
body{background:radial-gradient(60% 40% at 0% 0%,color-mix(in srgb,var(--accent) 12%,transparent),transparent 70%),radial-gradient(50% 40% at 100% 30%,color-mix(in srgb,var(--accent) 7%,transparent),transparent 70%),var(--bg);background-attachment:fixed}
.tabs{left:14px;right:14px;bottom:calc(10px + env(safe-area-inset-bottom));padding:6px;border:0;border-radius:30px;background:color-mix(in srgb,var(--card) 58%,transparent);-webkit-backdrop-filter:blur(24px) saturate(1.8);backdrop-filter:blur(24px) saturate(1.8);box-shadow:inset 0 1px 0 rgba(255,255,255,.65),inset 0 0 0 1px rgba(255,255,255,.35),0 18px 40px -16px rgba(16,16,24,.38)}
.tabs a{min-height:52px;justify-content:center;border-radius:24px;transition:background .25s ease,color .2s ease,transform .3s cubic-bezier(.32,1.15,.6,1)}
.tabs a:active{transform:scale(.94)}
.tabs a.on{color:var(--accent);background:color-mix(in srgb,var(--card) 92%,transparent);box-shadow:0 1px 2px rgba(16,16,24,.08),0 6px 16px -8px rgba(16,16,24,.25),inset 0 1px 0 rgba(255,255,255,.9)}
@media (prefers-color-scheme:dark){.tabs{box-shadow:inset 0 0 0 1px rgba(255,255,255,.08),0 18px 40px -16px rgba(0,0,0,.6)}.tabs a.on{background:rgba(255,255,255,.12);box-shadow:none}}

.scan-pane{position:fixed;inset:0;z-index:9;background:var(--bg);opacity:0;transform:translateY(16px);transition:opacity .3s cubic-bezier(.32,.72,0,1),transform .38s cubic-bezier(.32,.72,0,1)}
.scan-pane.in{opacity:1;transform:none}
body.pane-overlay .scan-pane{z-index:11}
.tabs{transition:transform .35s cubic-bezier(.32,.72,0,1),opacity .25s ease}
body.pane-overlay .tabs{transform:translateY(140%);opacity:0;pointer-events:none}
.scan-pane iframe{width:100%;height:100%;border:0;display:block;background:var(--bg)}
body.scanning{overflow:hidden}
</style></head><body><main>
<header><div><small>${esc(today < monday ? '다음 주 시간표' : '이번 주 시간표')}</small><h1>${esc(md(today))}</h1></div>
<div class="dds">${ddays.map((d) => `<span class="dd">${esc(d.title)} D-${dleft(d.date) || 'DAY'}</span>`).join('')}</div></header>
<section class="now" id="now" data-blocks="${esc(JSON.stringify(nowBlocks))}"><div class="lbl" id="n-lbl">오늘</div><div class="t" id="n-t">일정이 없어요</div><div class="sub"><span id="n-range"></span><b id="n-left"></b></div><div class="bar"><i id="n-bar"></i></div><div class="nexts" id="n-next"></div></section>
${(todayDay?.allDay ?? []).filter((/** @type {any} */ b) => !b.cancelled).length ? `<div style="margin-top:10px">${(todayDay?.allDay ?? []).filter((/** @type {any} */ b) => !b.cancelled).map((/** @type {any} */ b) => `<span class="chip">${esc(b.title)}</span>`).join('')}</div>` : ''}
${shownPeriods.length ? `<section class="grid" style="--n:${schoolDays.length}"><div></div>${schoolDays.map((d) => `<div class="h${d.date === today ? ' today' : ''}">${WD[d.weekday]}<b>${Number(d.date.slice(8))}</b></div>`).join('')}
${shownPeriods.map((p) => `<div class="p">${p.period}<small>${esc(p.start)}</small></div>${schoolDays.map((d) => gridCell(d, p)).join('')}`).join('')}</section>` : ''}
<div class="cards">
${lunch?.menu?.length ? `<section class="box meal wide"><h2>오늘 급식</h2><p>${esc(lunch.menu.join(' · '))}</p></section>` : ''}
<section class="box wide"><h2>오늘 일정 <em>${plans(todayDay).length || ''}</em></h2>${planRows(plans(todayDay))}</section>
${mats.items.length ? `<section class="box wide"><h2>오늘 할 분량</h2><ul class="list">${mats.items.slice(0, 5).map((x) => `<li${x.plan.late ? ' class="soon"' : ''}><span>${esc(x.title)}</span><small>${x.plan.leftToday ? `${x.plan.leftToday}${esc(x.plan.unit)} 남음` : '오늘 분량 끝'} · ${x.plan.done}/${x.plan.total}</small></li>`).join('')}</ul></section>` : ''}
<section class="box"><h2>할 일 <em>${tasks.length || ''}</em></h2>${tasks.length ? `<ul class="list">${tasks.slice(0, 6).map((t) => `<li${t.due_date < today ? ' class="soon"' : ''}><span>${esc(t.title)}</span><small>${t.due_date < today ? '밀림' : t.start_time ? esc(String(t.start_time).slice(0, 5)) : ''}</small></li>`).join('')}</ul>` : '<p class="empty">다 했어요</p>'}</section>
<section class="box"><h2>마감</h2>${due.length ? `<ul class="list">${due.slice(0, 5).map((a) => `<li${dleft(a.deadline) <= 3 ? ' class="soon"' : ''}><span>${esc(a.title)}</span><small>D-${dleft(a.deadline) || 'DAY'}</small></li>`).join('')}</ul>` : '<p class="empty">3주 안에 없어요</p>'}</section>
<section class="box wide"><h2>내일 · ${esc(md(tomorrow))}</h2>${tFirst ? `<p class="empty" style="margin-bottom:6px">첫 수업 ${hm(tFirst.start)} ${esc(tFirst.title)}</p>` : ''}${planRows(plans(tomorrowDay))}${bring.length ? `<p class="empty" style="margin-top:8px">준비물 · ${bring.map((x) => esc(`${x.title}${x.packed ? ' (챙김)' : ''}`)).join(', ')}</p>` : ''}</section>
</div>
<footer>${esc(kstTime())} 기준 · 다시 열면 새로 받아요</footer>
</main>
<div class="scan-pane" id="scanPane" hidden></div>
<nav class="tabs" aria-label="아래 메뉴">
<a class="on" href="" aria-current="page" data-tab="week"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="3"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>시간표</a>
<a href="${esc(scanHref)}" data-tab="scan"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10"/></svg>스캔</a>
</nav><script>
(function(){var pane=document.getElementById('scanPane');var tabs=document.querySelectorAll('.tabs a[data-tab]');var scanUrl=document.querySelector('.tabs a[data-tab=scan]').href;var frame=null,want=false;
function cam(on){if(frame&&frame.contentWindow)frame.contentWindow.postMessage({type:'infotype:cam',on:on},location.origin);}
function make(){if(frame)return;frame=document.createElement('iframe');frame.src=scanUrl+(scanUrl.indexOf('?')<0?'?':'&')+'embed=1&idle=1';frame.allow='camera; microphone; autoplay; clipboard-write';frame.title='스캔';pane.appendChild(frame);}
function show(t){tabs.forEach(function(a){var on=a.dataset.tab===t;a.classList.toggle('on',on);if(on)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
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
var cur=B.find(function(b){return b.s<=m&&m<b.e});var next=B.filter(function(b){return b.s>m});
if(cur){box.style.setProperty('--c',cur.c);$('n-lbl').textContent='지금';$('n-t').textContent=cur.t;$('n-range').textContent=hm(cur.s)+' – '+hm(cur.e);$('n-left').textContent=Math.ceil(cur.e-m)+'분 남음';$('n-bar').style.width=Math.round((m-cur.s)/(cur.e-cur.s)*100)+'%';}
else if(next.length){var n=next[0];box.style.setProperty('--c',n.c);$('n-lbl').textContent='다음';$('n-t').textContent=n.t;$('n-range').textContent=hm(n.s)+' – '+hm(n.e);var r=Math.ceil(n.s-m);$('n-left').textContent=(r>=60?Math.floor(r/60)+'시간 ':'')+(r%60)+'분 뒤';$('n-bar').style.width='0';}
else{$('n-lbl').textContent='오늘';$('n-t').textContent='남은 일정이 없어요';$('n-range').textContent='';$('n-left').textContent='';}
$('n-next').innerHTML=next.slice(cur?0:1,cur?3:4).map(function(b){return '<span><em>'+hm(b.s)+'</em>'+b.t.replace(/[<>&]/g,'')+'</span>'}).join('');
document.querySelectorAll('[data-s][data-e]').forEach(function(el){if(el===box)return;var s=+el.dataset.s,e=+el.dataset.e;el.classList.toggle('live',s<=m&&m<e);el.classList.toggle('past',e<=m);});}
tick();setInterval(tick,15000);
// 스캔을 누르기 전에 미리: 스캔 화면 파일을 받아 두고 서버도 깨워 둬요 (누르면 바로 열려요).
var warm=function(){try{fetch('/scan-prefetch.json').then(function(r){return r.ok?r.json():[]}).then(function(l){l.forEach(function(u,i){setTimeout(function(){fetch(u).catch(function(){})},i*40)})}).catch(function(){});
var sl=document.querySelector('.tabs a[href*="/s/"]');if(sl){var tk=sl.getAttribute('href').split('/s/')[1];fetch('/calendar/feed/'+tk+'.scan',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"action":"active"}'}).catch(function(){});}}catch(e){}};
if(document.readyState==='complete')setTimeout(warm,300);else addEventListener('load',function(){setTimeout(warm,300)});var loaded=Date.now();document.addEventListener('visibilitychange',function(){if(!document.hidden&&Date.now()-loaded>5*60e3)location.reload();});})();
</script></body></html>`;
}
