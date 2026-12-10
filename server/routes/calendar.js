// @ts-check
import { Router } from 'express';
import { emit, subscribe } from '../lib/live.js';
import { fileURLToPath } from 'node:url';
import ical from 'node-ical';
import { exec, many, one } from '../db/pool.js';
import { deleteIntegration, getIntegration, saveIntegration } from '../lib/accounts.js';
import { randomToken, uuid } from '../lib/crypto.js';
import { addDays, isValidDate, kstTime, todayKST } from '../lib/dates.js';
import { badRequest, notFound, upstream } from '../lib/errors.js';
import { calendarColor, calendarName, clearExternalCache, externalEvents, fetchAppleText, normalizeAppleUrl, openCalDav } from '../lib/external-calendar.js';
import { syncIcloud } from '../lib/icloud-sync.js';
import { makeIcs, normalizeEvent } from '../lib/ics.js';
import { config } from '../config.js';
import { parse, z } from '../lib/validate.js';
import { smallUpload } from '../middleware.js';
import { busyForRange } from './schedule.js';
import { categoryOf } from '../lib/classify.js';
import { isSaturdayOff, schoolMeals } from './school.js';
import { renderWidget, widgetSvg } from '../lib/widget-image.js';
import { livePage } from '../lib/widget-live.js';
import { weekPage } from '../lib/week-page.js';

const router = Router();

/** Tasks, assessment deadlines, project due dates and plan targets as calendar events. */
async function workspaceEvents(/** @type {string} */ userId, from = '2000-01-01', to = '2099-12-31') {
  const [tasks, assessments, projects] = await Promise.all([
    many('SELECT * FROM tasks WHERE user_id=$1 AND due_date BETWEEN $2 AND $3 AND NOT dropped', [userId, from, to]),
    many('SELECT * FROM assessments WHERE user_id=$1 AND deadline BETWEEN $2 AND $3', [userId, from, to]),
    many('SELECT * FROM projects WHERE user_id=$1 AND due_date BETWEEN $2 AND $3', [userId, from, to]),
  ]);
  const kindLabel = /** @type {Record<string, string>} */ ({ performance: '수행평가', exam: '지필평가', other: '평가' });
  return [
    ...tasks.map((t) => ({ group: /** @type {const} */ ('home'), uid: `task-${t.id}@infotype`, title: t.title, description: t.description, date: t.due_date, time: t.start_time, duration: t.duration_minutes, completed: t.completed })),
    ...assessments.map((a) => ({ group: /** @type {const} */ ('school'), uid: `assessment-${a.id}@infotype`, title: `${kindLabel[a.kind] || '평가'} · ${a.title}`, description: [a.subject, a.class_label].filter(Boolean).join(' · '), date: a.deadline, time: null, completed: a.status === 'submitted' })),
    ...projects.map((p) => ({ group: /** @type {const} */ ('home'), uid: `project-${p.id}@infotype`, title: `프로젝트 마감 · ${p.title}`, description: p.description, date: p.due_date, time: null, completed: p.status === 'done' })),
  ];
}

const squash = (/** @type {string} */ t) => String(t || '').replace(/\s+/g, '').toLowerCase();
const SCHOOL_KINDS = new Set(['lesson', 'lunch', 'academic', 'assessment', 'session']);
const SCHOOL_CATEGORIES = new Set(['학교', '수업', '휴강', '보강', '학사일정', '수행평가', '지필고사', '국가시험']);
/** Which of the three calendars (학교 · 학원 · 집·그외) a block belongs to. */
export function groupOf(/** @type {any} */ b) {
  if (SCHOOL_KINDS.has(b.kind)) return /** @type {const} */ ('school');
  // homework is the student's own work, whoever set it ("손샘 숙제"): never a 학원 class
  if (b.kind === 'task' || (b.kind !== 'lesson' && /숙제/.test(String(b.title || '')))) return /** @type {const} */ ('home');
  if (b.category === '학원') return /** @type {const} */ ('academy');
  // A 학원 class saved as 수업, 보강, 휴강 … ("손샘 내신", "ET 특강"): the name says 학원 unless it was set to 학교 on purpose.
  if (b.category !== '학교' && b.kind !== 'task' && categoryOf(String(b.title || '')) === '학원') return /** @type {const} */ ('academy');
  if (SCHOOL_CATEGORIES.has(b.category)) return /** @type {const} */ ('school');
  return /** @type {const} */ ('home');
}
export const FEED_GROUPS = /** @type {const} */ ({
  school: { name: 'INFOtype 학교', color: '#2F7BE5' },
  academy: { name: 'INFOtype 학원', color: '#F08C2E' },
  home: { name: 'INFOtype 집·그외', color: '#34A867' },
});

const KIND_NOTE = /** @type {Record<string, string>} */ ({ lesson: '수업', lunch: '점심', meal: '식사', trip: '이동', task: '할 일', recurring: '고정 일정', change: '일정', session: '수행평가', assessment: '평가', academic: '학사일정' });

/**
 * Everything on the site's calendar for Apple Calendar: classes, lunch and meals, the trip home,
 * fixed and one-off plans, tasks, 수행평가 sessions, school events and deadlines.
 * Each thing appears once: repeats are dropped, and anything that is already in the student's own
 * Apple calendars (same day, same title) is left out so it does not show twice there.
 */
export async function feedEvents(/** @type {string} */ userId) {
  const today = todayKST();
  const from = addDays(today, -14);
  const to = addDays(today, 60);
  const [week, apple, wide] = await Promise.all([
    busyForRange(userId, from, to, { external: false }).catch(() => ({ days: /** @type {any[]} */ ([]) })),
    externalEvents(userId, from, to, true).catch(() => []),
    workspaceEvents(userId, addDays(today, -120), addDays(today, 400)),
  ]);
  const inApple = new Set(apple.map((e) => `${e.date}|${squash(e.title)}`));
  /** @type {import('../lib/ics.js').IcsEvent[]} */
  const out = [];
  const seenUid = new Set();
  const seen = new Set();
  const add = (/** @type {import('../lib/ics.js').IcsEvent} */ e) => {
    // a class that is off is simply not there (no "휴강" sitting in the all-day row)
    if (!e.title || seenUid.has(e.uid) || isSaturdayOff(e.title) || /휴강/.test(e.title)) return;
    const key = `${e.date}|${e.time || ''}|${squash(e.title)}`;
    if (seen.has(key) || inApple.has(`${e.date}|${squash(e.title)}`)) return;
    seenUid.add(e.uid);
    seen.add(key);
    out.push(e);
  };
  for (const day of week.days) {
    for (const b of day.blocks ?? []) {
      if (b.start == null || b.end == null || b.cancelled || b.kind === 'external' || b.category === '휴강') continue;
      const date = b.start >= 1440 ? addDays(day.date, 1) : day.date;
      const title = b.kind === 'lesson' && b.period ? `${b.period}교시 ${b.title}` : String(b.title || '');
      add({
        uid: b.kind === 'task' ? `task-${b.id}@infotype` : `${b.kind}-${squash(String(b.id ?? title))}-${day.date}@infotype`,
        title,
        description: [KIND_NOTE[b.kind], b.location || b.room || '', b.changed ? '시간표 변경' : ''].filter(Boolean).join(' · '),
        date,
        time: hmText(b.start % 1440),
        duration: Math.max(5, b.end - b.start),
        completed: Boolean(b.completed),
        group: groupOf(b),
      });
    }
    for (const b of day.allDay ?? []) {
      if (b.cancelled || b.kind === 'external' || b.category === '휴강') continue;
      add({
        uid: b.kind === 'task' ? `task-${b.id}@infotype` : `${b.kind}-${squash(String(b.id ?? b.title))}-${day.date}@infotype`,
        title: String(b.title || ''),
        description: KIND_NOTE[b.kind] || '',
        date: day.date,
        time: null,
        completed: Boolean(b.completed),
        group: groupOf(b),
      });
    }
  }
  // Deadlines and tasks outside the next two months (and recent past).
  for (const e of wide) add(e);
  return out;
}

router.get('/export.ics', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : undefined;
  const to = isValidDate(req.query.to) ? String(req.query.to) : undefined;
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="infotype.ics"');
  res.send(makeIcs(from || to ? await workspaceEvents(req.session.userId, from, to) : await feedEvents(req.session.userId)));
});

router.get('/feed', async (req, res) => {
  const user = await one('SELECT calendar_token FROM users WHERE id=$1', [req.session.userId]);
  res.json({ url: `${config.baseUrl}/calendar/feed/${user?.calendar_token}.ics` });
});
router.post('/feed/rotate', async (req, res) => {
  const token = randomToken();
  await exec('UPDATE users SET calendar_token=$1 WHERE id=$2', [token, req.session.userId]);
  res.json({ url: `${config.baseUrl}/calendar/feed/${token}.ics` });
});

const hmText = (/** @type {number} */ m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const WATCH_COLORS = { meal: '#ffd60a', now: '#30d158', next: '#64d2ff', later: '#e5e5ea', task: '#ff9f0a', event: '#bf5af2', idle: '#8e8e93' };

/** What a watch face or home-screen widget needs: up to 8 coloured lines — what is on now, what comes next, tasks and school events. */
async function widgetData(/** @type {string} */ userId) {
  const today = todayKST();
  const mat = await import('./materials.js');
  const [day0, meals, sitting, plans] = await Promise.all([
    busyForRange(userId, today, today, { external: true }),
    schoolMeals(userId, today, today).catch(() => []),
    mat.scanActions.active(userId).catch(() => null),
    mat.todayPlans(userId).catch(() => ({ items: [] })),
  ]);
  const day = day0.days[0];
  const [h, m] = kstTime().split(':').map(Number);
  const now = h * 60 + m;
  const blocks = (day?.blocks ?? []).filter((/** @type {any} */ b) => b.start != null && b.end != null && b.kind !== 'lunch' && !b.cancelled && !b.completed).sort((/** @type {any} */ a, /** @type {any} */ b) => a.start - b.start);
  const current = blocks.find((/** @type {any} */ b) => b.start <= now && now < b.end);
  const upcoming = blocks.filter((/** @type {any} */ b) => b.start > now);
  const tasks = [
    ...blocks.filter((/** @type {any} */ b) => b.kind === 'task').map((/** @type {any} */ b) => b.title),
    ...(day?.allDay ?? []).filter((/** @type {any} */ b) => b.kind === 'task' && !b.completed).map((/** @type {any} */ b) => b.title),
  ];
  const events = (day?.allDay ?? []).filter((/** @type {any} */ b) => b.kind === 'academic' || b.kind === 'change').map((/** @type {any} */ b) => b.title);
  /** @type {{ text: string, color: string }[]} */
  const lines = [{ text: current ? `지금 ${current.title} · ${current.end - now}분 남음` : '지금 빈 시간', color: current ? WATCH_COLORS.now : WATCH_COLORS.idle }];
  if (!upcoming.length) lines.push({ text: '오늘 남은 일정 없음', color: WATCH_COLORS.idle });
  for (const [i, b] of upcoming.slice(0, 3).entries()) lines.push({ text: `${i === 0 ? '다음 ' : ''}${hmText(b.start)} ${b.title}`, color: i === 0 ? WATCH_COLORS.next : WATCH_COLORS.later });
  const lunch = meals.find((x) => x.meal === '중식') ?? meals[0];
  if (lunch?.menu.length) lines.push({ text: `급식 ${lunch.menu.slice(0, 5).join(', ')}`, color: WATCH_COLORS.meal });
  if (tasks.length) lines.push({ text: `할 일 ${tasks.length}개 · ${tasks[0]}`, color: WATCH_COLORS.task });
  for (const e of events.slice(0, 2)) lines.push({ text: e, color: WATCH_COLORS.event });
  const shown = lines.slice(0, 8);
  return {
    date: today,
    time: hmText(now),
    current: current ? { title: current.title, start: hmText(current.start), end: hmText(current.end), minutesLeft: current.end - now } : null,
    next: upcoming[0] ? { title: upcoming[0].title, start: hmText(upcoming[0].start), end: hmText(upcoming[0].end) } : null,
    tasksLeft: tasks.length,
    events,
    live: {
      date: today, blocks: blocks.map((/** @type {any} */ b) => ({ title: b.title, start: b.start, end: b.end })), lunch: lunch?.menu.slice(0, 6) ?? [], tasks, events,
      // 자료함 on the watch: the sitting in progress (finish it from the watch) and today's shares.
      sitting: sitting ? { id: sitting.id, title: sitting.title, kind: sitting.kind, unit: sitting.progress_unit === 'round' ? '회' : '쪽', pageFrom: sitting.page_from ?? sitting.pages_done ?? 0, startedAt: new Date(sitting.started_at).toISOString() } : null,
      plans: plans.items.slice(0, 5).map((x) => ({ title: x.title, left: x.plan.leftToday ?? 0, unit: x.plan.unit, done: x.plan.done, total: x.plan.total ?? 0 })),
    },
    image: {
      date: today,
      time: hmText(now),
      current: current ? { title: current.title, start: hmText(current.start), end: hmText(current.end), minutesLeft: current.end - now, progress: Math.min(1, Math.max(0, (now - current.start) / Math.max(1, current.end - current.start))) } : null,
      upcoming: upcoming.slice(0, 3).map((/** @type {any} */ b) => ({ title: b.title, start: hmText(b.start) })),
      lunch: lunch?.menu.slice(0, 6) ?? [],
      tasks,
      events,
    },
    lines: shown,
    text: shown.map((l) => l.text).join('\n'),
  };
}

const escapeHtml = (/** @type {string} */ t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] || c);

/** The same lines as rich text: Gothic font, one colour per kind, for Shortcuts' "Make Rich Text from HTML". */
const widgetHtml = (/** @type {{ lines: { text: string, color: string }[] }} */ data) =>
  `<div style="font-family:'Apple SD Gothic Neo','Noto Sans KR',sans-serif;font-size:15px;line-height:1.35">${data.lines
    .map((l, i) => `<div style="color:${l.color}"><font color="${l.color}"><b>${i === 0 ? escapeHtml(l.text) : ''}</b>${i === 0 ? '' : escapeHtml(l.text)}</font></div>`)
    .join('')}</div>`;

/**
 * 워치 단축어로 공부: <token>.study. GET lists the books (one per line, newest used first) for a 목록에서 선택;
 * POST {book} starts a sitting with that book (the same as scanning its label), POST {stop:true} finishes the one
 * going (its minutes go into the study time). Plain text back, short enough for the watch.
 */
async function studyShortcut(/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res, /** @type {string} */ token) {
  const user = await one('SELECT id FROM users WHERE calendar_token=$1 UNION ALL SELECT user_id FROM student_links WHERE token=$1 LIMIT 1', [token]);
  if (!user) return res.status(404).type('text/plain; charset=utf-8').send('주소가 맞지 않아요.');
  res.setHeader('Cache-Control', 'no-store');
  const books = await many(`SELECT m.id, m.title FROM materials m WHERE m.user_id=$1 AND (m.kind='book' AND m.status<>'filed' OR m.status IN ('new','doing'))
    ORDER BY (SELECT max(started_at) FROM material_sessions s WHERE s.material_id=m.id) DESC NULLS LAST, m.updated_at DESC LIMIT 40`, [user.id]);
  const active = await one(`SELECT s.id, s.started_at, m.title FROM material_sessions s JOIN materials m ON m.id=s.material_id WHERE s.user_id=$1 AND s.ended_at IS NULL ORDER BY s.started_at DESC LIMIT 1`, [user.id]);
  const text = (/** @type {string} */ t) => res.type('text/plain; charset=utf-8').send(t);
  const mins = (/** @type {any} */ a) => Math.max(0, Math.round((Date.now() - new Date(a.started_at).getTime()) / 60_000));
  if (req.method === 'GET') return text(books.map((b) => String(b.title)).join('\n'));
  const b = req.body ?? {};
  const { scanActions } = await import('./materials.js');
  if (b.stop === true || b.stop === 'true' || b.book === '그만') {
    if (!active) return text('진행 중인 공부가 없어요.');
    await scanActions.finish(user.id, active.id, {});
    return text(`${active.title} 끝 · ${mins(active)}분`);
  }
  const want = String(b.book ?? '').trim();
  if (!want) return text('책 이름이 없어요.');
  const pick = books.find((x) => x.title === want) ?? books.find((x) => String(x.title).includes(want) || want.includes(String(x.title)));
  if (!pick) return text(`${want}: 책을 찾지 못했어요.`);
  if (active && active.title === pick.title) return text(`${pick.title} 공부 중 · ${mins(active)}분`);
  await scanActions.start(user.id, pick.id, {});
  const k = new Date(Date.now() + 9 * 3600e3);
  return text(`${pick.title} 시작 · ${String(k.getUTCHours()).padStart(2, '0')}:${String(k.getUTCMinutes()).padStart(2, '0')}`);
}
/** Public, token-protected subscription feed for Apple/Google Calendar; `.live` / `.png` / `.html` / `.txt` / `.json` give the widget summary instead. */
/** @type {import('express').RequestHandler} */
export async function publicFeed(req, res) {
  const file = String(req.params.file || '');
  const study = /^([A-Za-z0-9_-]{20,})\.study$/.exec(file);
  if (study) return studyShortcut(req, res, study[1]);
  const live = /^([A-Za-z0-9_-]{20,})\.events$/.exec(file);
  if (live) {
    const u = await one('SELECT id FROM users WHERE calendar_token=$1', [live[1]]);
    if (!u) return res.status(404).end();
    return subscribe(u.id, req, res);
  }
  // The live page's font (a small Hangul subset of Pretendard).
  const font = /^Pretendard-(Bold|Medium)\.woff2$/.exec(file);
  if (font) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.type('font/woff2').sendFile(fileURLToPath(new URL(`../assets/fonts/Pretendard-${font[1]}.subset.woff2`, import.meta.url)));
  }
  // A cover photo taken in the app, for the quick-scan page opened by link (no sign-in there).
  const cover = /^([A-Za-z0-9_-]{20,})\.cover-([0-9a-f-]{36})$/.exec(file);
  if (cover) {
    const row = await one(`SELECT m.cover_image FROM materials m JOIN users u ON u.id=m.user_id
      WHERE (u.calendar_token=$1 OR u.id=(SELECT user_id FROM student_links WHERE token=$1)) AND m.id=$2 AND m.cover_image IS NOT NULL`, [cover[1], cover[2]]);
    if (!row) return res.status(404).send('Not found');
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    return res.type('image/jpeg').send(row.cover_image);
  }
  const kind = /\.(json|txt|html|png|live|week|webmanifest)$/.exec(file)?.[1];
  // <token>.ics = everything; <token>.school.ics / .academy.ics / .home.ics = one of the three calendars.
  const group = /** @type {'school' | 'academy' | 'home' | undefined} */ (/\.(school|academy|home)\.ics$/.exec(file)?.[1]);
  const token = file.replace(/(\.(school|academy|home))?\.(ics|json|txt|html|png|live|week|webmanifest)$/, '');
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) return res.status(404).send('Not found');
  const user = await one('SELECT id FROM users WHERE calendar_token=$1', [token]);
  if (!user) return res.status(404).send('Not found');
  if (kind === 'webmanifest') {
    // The quick timetable as its own home-screen app: opens straight to the .week page.
    res.setHeader('Cache-Control', 'no-store');
    return res.type('application/manifest+json').send(JSON.stringify({
      name: '시간표', short_name: '시간표', start_url: `/calendar/feed/${token}.week`, scope: '/', display: 'standalone',
      background_color: '#f4f5f9', theme_color: '#f4f5f9', lang: 'ko',
      icons: [
        { src: `${config.baseUrl}/timetable-round-192.png?v=1`, sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: `${config.baseUrl}/timetable-round-512.png?v=1`, sizes: '512x512', type: 'image/png', purpose: 'any' },
        { src: `${config.baseUrl}/timetable-512.png?v=1`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ],
    }));
  }
  if (kind === 'week') {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline' 'self' ${new URL(config.baseUrl).origin}; font-src 'self' ${new URL(config.baseUrl).origin}; img-src 'self' ${new URL(config.baseUrl).origin}; manifest-src 'self'; frame-src 'self' ${new URL(config.baseUrl).origin}; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'`);
    return res.type('text/html; charset=utf-8').send(await weekPage(user.id, `/calendar/feed/${token}.webmanifest`, `/s/${token}`));
  }
  if (kind) {
    const data = await widgetData(user.id);
    res.setHeader('Cache-Control', 'no-store');
    if (kind === 'json') return res.json(data);
    if (kind === 'live') {
      // This page runs its own clock script, so it gets its own, narrower policy.
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'");
      return res.type('text/html; charset=utf-8').send(livePage(data.live));
    }
    if (kind === 'png') {
      if (config.isWorker) return res.type('image/svg+xml').send(widgetSvg(data.image));
      return res.type('image/png').send(await renderWidget(data.image));
    }
    return kind === 'html' ? res.type('text/html; charset=utf-8').send(widgetHtml(data)) : res.type('text/plain; charset=utf-8').send(data.text);
  }
  const today = todayKST();
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Cache-Control', 'private, max-age=300');
  const all = await feedEvents(user.id);
  if (group) return res.send(makeIcs(all.filter((e) => e.group === group), FEED_GROUPS[group].name, FEED_GROUPS[group].color));
  res.send(makeIcs(all, 'INFOtype'));
}

/** Import an .ics file as tasks; re-importing updates the same events by UID. */
router.post('/import', smallUpload.single('calendar'), async (req, res) => {
  if (!req.file) throw badRequest('.ics 파일을 선택해 주세요.');
  let parsed;
  try {
    parsed = ical.parseICS(req.file.buffer.toString('utf8'));
  } catch {
    throw badRequest('캘린더 파일을 읽을 수 없어요.');
  }
  const userId = req.session.userId;
  const saved = (await getIntegration(userId, 'apple_ics_import')) || {};
  const map = { ...(saved.uidToTaskId || {}) };
  let imported = 0;
  let updated = 0;
  for (const item of Object.values(parsed)) {
    if (item.type !== 'VEVENT') continue;
    const e = normalizeEvent(item);
    if (!e) continue;
    const existing = map[e.uid] ? await one('SELECT id FROM tasks WHERE id=$1 AND user_id=$2', [map[e.uid], userId]) : null;
    if (existing) {
      await exec('UPDATE tasks SET title=$1, description=$2, due_date=$3, start_time=$4, duration_minutes=$5, updated_at=now() WHERE id=$6', [e.title, e.description, e.date, e.time || null, Math.min(1440, e.duration), existing.id]);
      updated++;
    } else {
      const id = uuid();
      await exec(`INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,'캘린더',now(),now())`, [
        id, userId, e.title, e.description, e.date, e.time || null, Math.min(1440, e.duration),
      ]);
      map[e.uid] = id;
      imported++;
    }
  }
  await saveIntegration(userId, 'apple_ics_import', { uidToTaskId: map, lastImportAt: new Date().toISOString() });
  res.json({ imported, updated });
});

/** External calendar events for a range (Apple public URL + iCloud CalDAV). */
router.get('/external', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : todayKST();
  const to = isValidDate(req.query.to) ? String(req.query.to) : addDays(from, 45);
  if (to < from || to > addDays(from, 120)) throw badRequest('날짜 범위를 확인해 주세요.');
  res.json(await externalEvents(req.session.userId, from, to));
});

// Apple public calendar URL -----------------------------------------------------
router.post('/apple-source', async (req, res) => {
  const url = normalizeAppleUrl(req.body?.url);
  await fetchAppleText(url);
  await saveIntegration(req.session.userId, 'apple_calendar', { url });
  clearExternalCache(req.session.userId);
  res.json({ ok: true });
});
router.delete('/apple-source', async (req, res) => {
  await deleteIntegration(req.session.userId, 'apple_calendar');
  clearExternalCache(req.session.userId);
  res.json({ ok: true });
});

// Private iCloud calendars via CalDAV (app-specific password) ------------------
router.post('/icloud', async (req, res) => {
  const b = parse(z.object({ email: z.string().trim().toLowerCase().email('iCloud 이메일을 확인해 주세요.'), appPassword: z.string().transform((v) => v.replace(/[\s-]/g, '')) }), req.body);
  if (b.appPassword.length < 8) throw badRequest('앱 전용 암호를 확인해 주세요.');
  let opened;
  try {
    opened = await openCalDav(b.email, b.appPassword);
  } catch {
    throw badRequest('iCloud에 연결하지 못했어요. Apple ID와 앱 전용 암호를 확인해 주세요.');
  }
  const calendars = opened.calendars.map((c, i) => ({ url: c.url, name: calendarName(c), color: calendarColor(c, i) }));
  await saveIntegration(req.session.userId, 'apple_caldav', { email: b.email, password: b.appPassword, selectedCalendarUrls: calendars.map((c) => c.url), writeCalendarUrl: calendars[0]?.url });
  clearExternalCache(req.session.userId);
  res.json({ ok: true, calendars });
});

router.get('/icloud', async (req, res) => {
  const saved = await getIntegration(req.session.userId, 'apple_caldav');
  if (!saved?.email) return res.json({ connected: false });
  let calendars = [];
  try {
    const opened = await openCalDav(saved.email, saved.password);
    calendars = opened.calendars.map((c, i) => ({ url: c.url, name: calendarName(c), color: calendarColor(c, i) }));
  } catch {
    throw upstream('iCloud에 연결하지 못했어요. 앱 전용 암호가 만료되었는지 확인해 주세요.');
  }
  res.json({ connected: true, email: saved.email, calendars, selected: saved.selectedCalendarUrls || [], writeCalendarUrl: saved.writeCalendarUrl || null, lastSyncAt: saved.lastSyncAt || null, lastSyncStats: saved.lastSyncStats || null, autoSync: saved.autoSync !== false });
});

router.patch('/icloud', async (req, res) => {
  const b = parse(z.object({ selected: z.array(z.string().url()).max(50), writeCalendarUrl: z.string().url().nullable().optional(), autoSync: z.boolean().optional() }), req.body);
  const saved = await getIntegration(req.session.userId, 'apple_caldav');
  if (!saved?.email) throw badRequest('iCloud 캘린더를 먼저 연결해 주세요.');
  await saveIntegration(req.session.userId, 'apple_caldav', { ...saved, selectedCalendarUrls: b.selected, writeCalendarUrl: b.writeCalendarUrl ?? saved.writeCalendarUrl, autoSync: b.autoSync ?? saved.autoSync ?? true });
  clearExternalCache(req.session.userId);
  res.json({ ok: true });
});

router.delete('/icloud', async (req, res) => {
  await deleteIntegration(req.session.userId, 'apple_caldav');
  clearExternalCache(req.session.userId);
  res.json({ ok: true });
});

/**
 * Remove the events INFOtype once wrote into iCloud (UIDs starting with "infotype-") from every calendar.
 * The subscription now carries everything, so those old copies only show up twice.
 */
router.post('/icloud/cleanup', async (req, res) => {
  const saved = await getIntegration(req.session.userId, 'apple_caldav');
  if (!saved?.email) throw badRequest('iCloud 캘린더를 먼저 연결해 주세요.');
  let removed = 0;
  try {
    const { client, calendars } = await openCalDav(saved.email, saved.password);
    for (const calendar of calendars) {
      const objects = await client.fetchCalendarObjects({ calendar }).catch(() => []);
      for (const object of objects || []) {
        if (!/UID:infotype-/.test(String(object?.data || ''))) continue;
        await client.deleteCalendarObject({ calendarObject: object }).then(() => { removed++; }).catch(() => {});
      }
    }
  } catch (error) {
    throw upstream(`iCloud에 연결하지 못했어요. ${/** @type {Error} */ (error).message}`);
  }
  // No more writing into iCloud from here on.
  await saveIntegration(req.session.userId, 'apple_caldav', { ...saved, autoSync: false, syncSnapshots: {} });
  res.json({ removed, message: removed ? `iCloud에서 예전에 보낸 INFOtype 일정 ${removed}개를 지웠어요.` : '지울 예전 INFOtype 일정이 없어요.' });
});

/** Run the two-way iCloud sync now. */
router.post('/icloud/sync', async (req, res) => {
  const saved = await getIntegration(req.session.userId, 'apple_caldav');
  if (!saved?.email) throw badRequest('iCloud 캘린더를 먼저 연결해 주세요.');
  let r;
  try {
    r = await syncIcloud(req.session.userId);
  } catch (error) {
    throw upstream(`iCloud와 동기화하지 못했어요. ${/** @type {Error} */ (error).message}`);
  }
  if ('skipped' in r) return res.json({ message: '이미 동기화하고 있어요. 잠시 후 다시 확인해 주세요.' });
  const s = /** @type {any} */ (r);
  res.json({ ...s, message: `iCloud 동기화 완료 · 보냄 ${s.created + s.pushed} · 받아옴 ${s.pulled} · 정리 ${s.removedRemote + s.removedLocal}` });
});

export default router;

/**
 * Quick scan without signing in: the secret link says whose 자료함 it is (the student chose this).
 * POST /calendar/feed/<token>.scan with { action, ... } — only the scan actions: find, start, finish, status.
 */
export async function publicScan(/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res) {
  const file = String(req.params.file || '');
  const study = /^([A-Za-z0-9_-]{20,})\.study$/.exec(file);
  if (study) return studyShortcut(req, res, study[1]);
  const m = /^([A-Za-z0-9_-]{20,})\.scan$/.exec(file);
  if (!m) return res.status(404).json({ error: 'Not found' });
  // the quick-scan link, or the 학생 앱's own address
  const user = await one('SELECT id FROM users WHERE calendar_token=$1 UNION ALL SELECT user_id FROM student_links WHERE token=$1 LIMIT 1', [m[1]]);
  if (!user) return res.status(404).json({ error: 'Not found' });
  res.setHeader('Cache-Control', 'no-store');
  const b = req.body ?? {};
  const { scanActions, linkAcademyByTitle } = await import('./materials.js');
  // In-app cover photos sit behind sign-in; on this page they come through the link instead.
  const token = m[1];
  /** @param {any} v */
  const relink = (v) => {
    if (Array.isArray(v)) return v.map(relink);
    if (v && typeof v === 'object') {
      const out = { ...v };
      for (const k of ['cover_url']) if (typeof out[k] === 'string' && out[k].startsWith('/api/materials/')) out[k] = `/calendar/feed/${token}.cover-${out[k].split('/')[3]}?${out[k].split('?')[1] || ''}`;
      if (out.material) out.material = relink(out.material);
      return out;
    }
    return v;
  };
  const json = res.json.bind(res);
  res.json = (/** @type {any} */ body) => json(relink(body));
  switch (b.action) {
    case 'animations': {
      if (b.after === undefined) {
        const initial = await one(
          `WITH latest AS (
             SELECT COALESCE(max(id),0)::bigint AS cursor
               FROM animation_events WHERE user_id=$1
           ), recent AS (
             SELECT id, event_key, title, kind, created_at
               FROM animation_events
              WHERE user_id=$1 AND created_at >= now() - interval '12 seconds'
              ORDER BY id ASC LIMIT 50
           )
           SELECT latest.cursor,
                  COALESCE((SELECT json_agg(recent ORDER BY recent.id) FROM recent), '[]'::json) AS events
             FROM latest`,
          [user.id],
        );
        return res.json({ events: initial?.events ?? [], cursor: Number(initial?.cursor ?? 0) });
      }
      const after = Math.max(0, Number(b.after) || 0);
      const rows = await many(
        `SELECT id, event_key, title, kind, created_at
           FROM animation_events
          WHERE user_id=$1 AND id>$2
          ORDER BY id ASC LIMIT 50`,
        [user.id, after],
      );
      return res.json({ events: rows, cursor: rows.length ? Number(rows[rows.length - 1].id) : after });
    }
    case 'animation': {
      const kind = b.kind;
      const title = String(b.title ?? '').trim().slice(0, 200);
      const eventKey = String(b.event_key ?? '');
      if (!['start', 'done', 'pack', 'homework', 'submit', 'assign'].includes(kind) || !/^[0-9a-f-]{36}$/i.test(eventKey)) {
        return res.status(400).json({ error: '잘못된 애니메이션 이벤트예요.' });
      }
      const row = await one(
        `INSERT INTO animation_events(event_key,user_id,title,kind)
         VALUES($1,$2,$3,$4)
         ON CONFLICT(event_key) DO NOTHING
         RETURNING id,event_key,title,kind,created_at`,
        [eventKey, user.id, title, kind],
      );
      if (row) await emit(user.id, { type: 'animation', event: row });
      return res.status(row ? 201 : 200).json(row ?? { duplicate: true });
    }
    case 'active': return res.json(await scanActions.active(user.id));
    case 'pause': return res.json(await scanActions.pause(user.id, b.paused !== false));
    case 'resolve': return res.json(await scanActions.resolve(user.id, String(b.code || ''), { autostart: b.autostart === true, skipSupply: b.skip_supply === true }));
    case 'lookup': return res.json(await scanActions.lookup(user.id, String(b.code || '')));
    case 'folder-lookup': return res.json(await scanActions.folderLookup(user.id, String(b.code || '')));
    case 'folder-items': return res.json(await scanActions.folderItems(user.id, String(b.id || '')));
    case 'history': return res.json(await scanActions.history(user.id, String(b.id || '')));
    case 'start': return res.status(201).json(await scanActions.start(user.id, String(b.id || ''), { use_time_limit: b.use_time_limit === true }));
    case 'finish': return res.json(await scanActions.finish(user.id, String(b.sid || ''), { page_to: b.page_to, done: b.done, note: b.note, units: b.units, focus: b.focus }));
    case 'status': return res.json(await scanActions.status(user.id, String(b.id || ''), b.status));
    case 'open': return res.json(await scanActions.open(user.id));
    case 'insight': return res.json(await scanActions.insight(user.id, String(b.id || '')));
    case 'units': return res.json(await scanActions.units(user.id, String(b.id || '')));
    case 'match': return res.json(await scanActions.match(user.id, b.text, b.sig));
    case 'shelf': return res.json(await scanActions.shelf(user.id, b.texts));
    case 'where': return res.json(await scanActions.where(user.id, String(b.code || '')));
    case 'homework-edit': return res.json(await scanActions.editHomework(user.id, String(b.id || ''), b));
    case 'homework-reopen': return res.json(await scanActions.reopenHomework(user.id, String(b.id || ''), typeof b.prompt_key === 'string' ? b.prompt_key : undefined));
    case 'homework-none': return res.json(await scanActions.noHomework(user.id, String(b.id || ''), typeof b.prompt_key === 'string' ? b.prompt_key : undefined));
    case 'routines': return res.json(await scanActions.routines(user.id));
    case 'academy-link': return res.json(await linkAcademyByTitle(user.id, String(b.title || ''), String(b.routine_id || ''), typeof b.on === 'boolean' ? b.on : undefined));
    case 'routine-link': return res.json(await scanActions.linkRoutine(user.id, String(b.routine_id || ''), String(b.id || '')));
    case 'homework': return res.json(await scanActions.homework(user.id, String(b.id || '')));
    case 'assign': return res.status(201).json(await scanActions.assign(user.id, String(b.id || ''), { page_from: b.page_from, page_to: b.page_to, due_date: b.due_date, note: b.note, prompt_key: b.prompt_key, ranges: b.ranges }));
    case 'answers': { const { answerActions } = await import('../lib/answerKeys.js'); return res.json(await answerActions.keys(user.id, String(b.id || ''), b.who)); }
    case 'answer-mark': { const { answerActions } = await import('../lib/answerKeys.js'); return res.status(201).json(await answerActions.mark(user.id, String(b.id || ''), String(b.key || ''), b.answers, b.seconds, b.who)); }
    case 'answer-clear': { const { answerActions } = await import('../lib/answerKeys.js'); return res.json(await answerActions.clearMarks(user.id, String(b.id || ''), b.who)); }
    case 'answer-unmark': { const { answerActions } = await import('../lib/answerKeys.js'); return res.json(await answerActions.unmark(user.id, String(b.id || ''))); }
    case 'sheet': { const { bookForSheet } = await import('../lib/answerKeys.js'); return res.json(await bookForSheet(user.id, b.code)); }
    case 'places': return res.json(await scanActions.places(user.id));
    case 'move': return res.json(await scanActions.move(user.id, String(b.code || ''), b.location));
    case 'supply': { const { supplyForCode } = await import('./daily.js'); return res.json(await supplyForCode(user.id, String(b.code || ''))); }
    case 'pack': { const { packSupply } = await import('./daily.js'); return res.json(await packSupply(user.id, String(b.id || ''), String(b.day || '').slice(0, 10))); }
    default: return res.status(400).json({ error: '알 수 없는 요청이에요.' });
  }
}
