// @ts-check
import { addDays, kstTime, mondayOf, todayKST, weekdayOf } from './dates.js';
import { busyForRange } from '../routes/schedule.js';
import { schoolMeals } from '../routes/school.js';
import { nextSchoolDay, suppliesFor } from '../routes/daily.js';
import { many } from '../db/pool.js';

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
export async function weekPage(/** @type {string} */ userId) {
  const today = todayKST();
  const wd = weekdayOf(today);
  // On the weekend the week ahead is the useful one.
  const monday = wd === 6 ? addDays(today, 2) : wd === 0 ? addDays(today, 1) : mondayOf(today);
  const from = today < monday ? today : monday;
  const to = addDays(monday, 6);
  const bringDay = nextSchoolDay(today);
  const [week, meals, tasks, due, ddays, bring] = await Promise.all([
    busyForRange(userId, from, to, { external: false }),
    schoolMeals(userId, today, today).catch(() => []),
    many(`SELECT title, due_date::text AS due_date, start_time FROM tasks WHERE user_id=$1 AND completed=false AND due_date <= $2 AND due_date >= $3 ORDER BY due_date, start_time NULLS LAST LIMIT 12`, [userId, today, addDays(today, -14)]),
    many(`SELECT title, subject, kind, deadline::text AS deadline FROM assessments WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2 AND $3 ORDER BY deadline LIMIT 6`, [userId, today, addDays(today, 21)]),
    many(`SELECT title, date::text AS date FROM ddays WHERE user_id=$1 AND date >= $2 ORDER BY pinned DESC, date LIMIT 2`, [userId, today]).catch(() => []),
    suppliesFor(userId, bringDay).catch(() => []),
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
  const title = '시간표';
  return `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${title}"><meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="theme-color" content="#f6f7f9" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#16181c" media="(prefers-color-scheme: dark)">
<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=9"><title>${title}</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#1d2129;--muted:#6b7280;--line:#e6e8ec;--accent:#2f7be5;--accent-soft:#e8f1fd;--warn:#c2410c;--warn-soft:#fff1e6;--ok:#15803d}
@media (prefers-color-scheme:dark){:root{--bg:#16181c;--card:#1f2227;--ink:#eceef1;--muted:#9aa1ab;--line:#2e3238;--accent:#7cb0f5;--accent-soft:#1f3048;--warn:#fdba74;--warn-soft:#3a2a1c;--ok:#4ade80}}
*{box-sizing:border-box}html,body{margin:0;background:var(--bg);color:var(--ink);font:500 15px/1.45 -apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Pretendard","Noto Sans KR",sans-serif;-webkit-text-size-adjust:100%}
main{max-width:720px;margin:0 auto;padding:calc(14px + env(safe-area-inset-top)) 14px calc(24px + env(safe-area-inset-bottom))}
header h1{font-size:24px;margin:2px 0 2px;letter-spacing:-.02em}#now{color:var(--accent);font-weight:700;min-height:1.4em}
section{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:12px 14px;margin-top:12px}
h2{font-size:15px;margin:0 0 8px;color:var(--muted);font-weight:700}
.agenda{list-style:none;margin:0;padding:0}.agenda li{display:grid;grid-template-columns:62px 1fr auto;gap:8px;align-items:baseline;padding:8px 6px;border-radius:10px}
.agenda li+li{border-top:1px solid var(--line)}.agenda time{font-variant-numeric:tabular-nums;font-weight:700;font-size:14px}.agenda time span{display:block;color:var(--muted);font-weight:500;font-size:12px}
.agenda li{border-left:4px solid var(--c,transparent);padding-left:10px}.agenda b{font-weight:700}.agenda i{font-style:normal;font-size:12px;color:var(--muted)}.agenda li.changed b{color:var(--warn)}.agenda li.done b{text-decoration:line-through;color:var(--muted)}
.agenda li.now{background:var(--accent-soft);border-color:transparent}.agenda li.now+li{border-top-color:transparent}.agenda li.past{opacity:.45}
.chip{display:inline-block;margin:0 6px 8px 0;padding:3px 9px;border-radius:999px;background:var(--warn-soft);color:var(--warn);font-size:13px;font-weight:700}
.empty{color:var(--muted);margin:4px 0}.menu{margin:0;color:var(--ink)}
table{width:100%;border-collapse:separate;border-spacing:3px;table-layout:fixed}th{font-size:12px;color:var(--muted);font-weight:700;padding:4px 0}
th.today{color:var(--accent)}td{background:var(--bg);border-radius:8px;text-align:center;padding:9px 2px;font-size:13.5px;font-weight:700;word-break:keep-all;overflow-wrap:anywhere}
td{background:color-mix(in srgb,var(--c,var(--bg)) 30%,var(--card))}td.none{background:transparent}.dd{display:inline-block;margin:6px 6px 0 0;padding:3px 10px;border-radius:999px;background:var(--accent-soft);color:var(--accent);font-weight:800;font-size:13px}.list{list-style:none;margin:0;padding:0}.list li{display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-top:1px solid var(--line)}.list li:first-child{border-top:0}.list small{color:var(--muted);white-space:nowrap}.list .soon small{color:var(--warn);font-weight:700}td.changed{color:var(--warn);background:var(--warn-soft)}td.today{box-shadow:inset 0 0 0 2px var(--accent)}
th.p{width:34px;font-variant-numeric:tabular-nums}th.p small{display:block;font-weight:500;font-size:10px}
footer{color:var(--muted);font-size:12px;text-align:center;margin-top:14px}
</style></head><body><main>
<header><h1>${esc(md(today))}</h1><div id="now"></div>${ddays.map((d) => `<span class="dd">${esc(d.title)} D-${dleft(d.date) || 'DAY'}</span>`).join('')}</header>
<section><h2>오늘</h2>${agenda(byDate.get(today))}</section>
${tasks.length ? `<section><h2>할 일</h2><ul class="list">${tasks.map((t) => `<li${t.due_date < today ? ' class="soon"' : ''}><span>${esc(t.title)}</span><small>${t.due_date < today ? '밀림' : t.start_time ? esc(String(t.start_time).slice(0, 5)) : '오늘'}</small></li>`).join('')}</ul></section>` : ''}
${lunch?.menu?.length ? `<section><h2>오늘 급식</h2><p class="menu">${esc(lunch.menu.join(', '))}</p></section>` : ''}
<section><h2>${today < monday ? '다음 주' : '이번 주'} 시간표</h2><table><thead><tr><th class="p"></th>${schoolDays.map((d) => `<th class="${d.date === today ? 'today' : ''}">${WD[d.weekday]}<br>${Number(d.date.slice(8))}</th>`).join('')}</tr></thead><tbody>
${periods.filter((p) => schoolDays.some((d) => cell(d, p) !== '<td class="none"></td>')).map((p) => `<tr><th class="p">${p.period}<small>${esc(p.start)}</small></th>${schoolDays.map((d) => cell(d, p).replace('<td class="', `<td class="${d.date === today ? 'today ' : ''}`)).join('')}</tr>`).join('')}
</tbody></table></section>
${due.length ? `<section><h2>다가오는 마감</h2><ul class="list">${due.map((a) => `<li${dleft(a.deadline) <= 3 ? ' class="soon"' : ''}><span>${esc([a.subject, a.title].filter(Boolean).join(' · '))}</span><small>${esc(a.deadline.slice(5).replace('-', '/'))} · D-${dleft(a.deadline) || 'DAY'}</small></li>`).join('')}</ul></section>` : ''}
${bring.length ? `<section><h2>${esc(md(bringDay))} 준비물</h2><ul class="list">${bring.map((x) => `<li><span>${x.packed ? '✓ ' : ''}${esc(x.title)}</span><small>${esc(x.subject || '')}</small></li>`).join('')}</ul></section>` : ''}
<section><h2>내일 · ${esc(md(tomorrow))}</h2>${agenda(byDate.get(tomorrow))}</section>
<footer>${esc(kstTime())} 기준 · 화면을 다시 열면 새로 받아요</footer>
</main><script>
(function(){var el=document.getElementById('now');function tick(){var d=new Date(Date.now()+9*3600e3);var m=d.getUTCHours()*60+d.getUTCMinutes();var cur=null,next=null;
document.querySelectorAll('section:nth-of-type(1) .agenda li').forEach(function(li){var s=+li.dataset.s,e=+li.dataset.e;li.classList.toggle('now',s<=m&&m<e);li.classList.toggle('past',e<=m);if(s<=m&&m<e&&!cur)cur=li;if(s>m&&!next)next=li;});
var t=function(li){return li.querySelector('b').textContent};if(cur){el.textContent='지금 '+t(cur)+' · '+(+cur.dataset.e-m)+'분 남음';}else if(next){var r=+next.dataset.s-m;el.textContent='다음 '+t(next)+' · '+(r>=60?Math.floor(r/60)+'시간 ':'')+(r%60)+'분 뒤';}else el.textContent='';}
tick();setInterval(tick,30000);var loaded=Date.now();document.addEventListener('visibilitychange',function(){if(!document.hidden&&Date.now()-loaded>5*60e3)location.reload();});})();
</script></body></html>`;
}
