// @ts-check
import { Router } from 'express';
import ical from 'node-ical';
import { exec, many, one } from '../db/pool.js';
import { deleteIntegration, getIntegration, saveIntegration } from '../lib/accounts.js';
import { randomToken, uuid } from '../lib/crypto.js';
import { addDays, isValidDate, todayKST } from '../lib/dates.js';
import { badRequest, notFound, upstream } from '../lib/errors.js';
import { calendarName, externalEvents, fetchAppleText, normalizeAppleUrl, openCalDav, PALETTE } from '../lib/external-calendar.js';
import { makeIcs, makeTaskIcs, normalizeEvent, patchTaskIcs } from '../lib/ics.js';
import { config } from '../config.js';
import { parse, z } from '../lib/validate.js';
import { smallUpload } from '../middleware.js';

const router = Router();

/** Tasks, assessment deadlines, project due dates and plan targets as calendar events. */
async function workspaceEvents(/** @type {string} */ userId, from = '2000-01-01', to = '2099-12-31') {
  const [tasks, assessments, projects] = await Promise.all([
    many('SELECT * FROM tasks WHERE user_id=$1 AND due_date BETWEEN $2 AND $3', [userId, from, to]),
    many('SELECT * FROM assessments WHERE user_id=$1 AND deadline BETWEEN $2 AND $3', [userId, from, to]),
    many('SELECT * FROM projects WHERE user_id=$1 AND due_date BETWEEN $2 AND $3', [userId, from, to]),
  ]);
  const kindLabel = /** @type {Record<string, string>} */ ({ performance: '수행평가', exam: '지필평가', other: '평가' });
  return [
    ...tasks.map((t) => ({ uid: `task-${t.id}@infotype`, title: t.title, description: t.description, date: t.due_date, time: t.start_time, duration: t.duration_minutes, completed: t.completed })),
    ...assessments.map((a) => ({ uid: `assessment-${a.id}@infotype`, title: `${kindLabel[a.kind] || '평가'} · ${a.title}`, description: [a.subject, a.class_label].filter(Boolean).join(' · '), date: a.deadline, time: null, completed: a.status === 'submitted' })),
    ...projects.map((p) => ({ uid: `project-${p.id}@infotype`, title: `프로젝트 마감 · ${p.title}`, description: p.description, date: p.due_date, time: null, completed: p.status === 'done' })),
  ];
}

router.get('/export.ics', async (req, res) => {
  const from = isValidDate(req.query.from) ? String(req.query.from) : undefined;
  const to = isValidDate(req.query.to) ? String(req.query.to) : undefined;
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="infotype.ics"');
  res.send(makeIcs(await workspaceEvents(req.session.userId, from, to)));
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

/** Public, token-protected subscription feed for Apple/Google Calendar. */
/** @type {import('express').RequestHandler} */
export async function publicFeed(req, res) {
  const token = String(req.params.file || '').replace(/\.ics$/, '');
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) return res.status(404).send('Not found');
  const user = await one('SELECT id FROM users WHERE calendar_token=$1', [token]);
  if (!user) return res.status(404).send('Not found');
  const today = todayKST();
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Cache-Control', 'private, max-age=300');
  res.send(makeIcs(await workspaceEvents(user.id, addDays(today, -120), addDays(today, 400)), 'INFOtype'));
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
  res.json({ ok: true });
});
router.delete('/apple-source', async (req, res) => {
  await deleteIntegration(req.session.userId, 'apple_calendar');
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
  const calendars = opened.calendars.map((c, i) => ({ url: c.url, name: calendarName(c), color: PALETTE[i % PALETTE.length] }));
  await saveIntegration(req.session.userId, 'apple_caldav', { email: b.email, password: b.appPassword, selectedCalendarUrls: calendars.map((c) => c.url), writeCalendarUrl: calendars[0]?.url });
  res.json({ ok: true, calendars });
});

router.get('/icloud', async (req, res) => {
  const saved = await getIntegration(req.session.userId, 'apple_caldav');
  if (!saved?.email) return res.json({ connected: false });
  let calendars = [];
  try {
    const opened = await openCalDav(saved.email, saved.password);
    calendars = opened.calendars.map((c, i) => ({ url: c.url, name: calendarName(c), color: PALETTE[i % PALETTE.length] }));
  } catch {
    throw upstream('iCloud에 연결하지 못했어요. 앱 전용 암호가 만료되었는지 확인해 주세요.');
  }
  res.json({ connected: true, email: saved.email, calendars, selected: saved.selectedCalendarUrls || [], writeCalendarUrl: saved.writeCalendarUrl || null, lastSyncAt: saved.lastSyncAt || null });
});

router.patch('/icloud', async (req, res) => {
  const b = parse(z.object({ selected: z.array(z.string().url()).max(50), writeCalendarUrl: z.string().url().nullable().optional() }), req.body);
  const saved = await getIntegration(req.session.userId, 'apple_caldav');
  if (!saved?.email) throw badRequest('iCloud 캘린더를 먼저 연결해 주세요.');
  await saveIntegration(req.session.userId, 'apple_caldav', { ...saved, selectedCalendarUrls: b.selected, writeCalendarUrl: b.writeCalendarUrl ?? saved.writeCalendarUrl });
  res.json({ ok: true });
});

router.delete('/icloud', async (req, res) => {
  await deleteIntegration(req.session.userId, 'apple_caldav');
  res.json({ ok: true });
});

/**
 * Push open INFOtype tasks (today onward) to the chosen iCloud calendar and keep
 * them updated. Remote copies are written with stable UIDs; changes made in
 * iCloud to those events are pulled back.
 */
router.post('/icloud/sync', async (req, res) => {
  const userId = req.session.userId;
  const saved = await getIntegration(userId, 'apple_caldav');
  if (!saved?.email) throw badRequest('iCloud 캘린더를 먼저 연결해 주세요.');
  let opened;
  try {
    opened = await openCalDav(saved.email, saved.password);
  } catch {
    throw upstream('iCloud에 연결하지 못했어요.');
  }
  const target = opened.calendars.find((c) => c.url === saved.writeCalendarUrl) || opened.calendars[0];
  if (!target) throw notFound('쓸 수 있는 iCloud 캘린더가 없어요.');
  const today = todayKST();
  const objects = await opened.client.fetchCalendarObjects({ calendar: target }).catch(() => []);
  /** @type {Map<string, any>} */
  const remote = new Map();
  for (const object of objects) {
    if (!object?.data) continue;
    try {
      for (const item of Object.values(ical.parseICS(object.data))) {
        if (item.type === 'VEVENT' && String(item.uid || '').startsWith('infotype-task-')) remote.set(String(item.uid), { object, item });
      }
    } catch {
      /* skip unreadable objects */
    }
  }
  const snapshots = { ...(saved.snapshots || {}) };
  const tasks = await many('SELECT * FROM tasks WHERE user_id=$1 AND due_date >= $2 AND completed=false', [userId, addDays(today, -1)]);
  let created = 0;
  let pushed = 0;
  let pulled = 0;
  const shape = (/** @type {any} */ t) => JSON.stringify([t.title, t.description || '', t.due_date, t.start_time || '', Number(t.duration_minutes) || 30]);
  for (const task of tasks) {
    const uid = `infotype-task-${task.id}@infotype.app`;
    const existing = remote.get(uid);
    const local = shape(task);
    if (!existing) {
      const r = await opened.client.createCalendarObject({ calendar: target, filename: `infotype-${task.id}.ics`, iCalString: makeTaskIcs(/** @type {any} */ (task), uid) });
      if (r && r.ok === false) throw upstream('iCloud에 일정을 저장하지 못했어요.');
      snapshots[uid] = local;
      created++;
      continue;
    }
    const e = normalizeEvent(existing.item);
    if (!e) continue;
    const remoteShape = JSON.stringify([e.title, e.description, e.date, e.time || '', e.allDay ? Number(task.duration_minutes) || 30 : e.duration]);
    const base = snapshots[uid];
    if (base && remoteShape !== base && local === base) {
      await exec('UPDATE tasks SET title=$1, description=$2, due_date=$3, start_time=$4, duration_minutes=$5, updated_at=now() WHERE id=$6', [
        e.title, e.description, e.date, e.time || null, e.allDay ? task.duration_minutes : Math.min(1440, e.duration), task.id,
      ]);
      snapshots[uid] = remoteShape;
      pulled++;
    } else if (local !== base) {
      const r = await opened.client.updateCalendarObject({ calendarObject: { ...existing.object, data: patchTaskIcs(existing.object.data, task) } });
      if (r && r.ok === false) throw upstream('iCloud 일정을 고치지 못했어요.');
      snapshots[uid] = local;
      pushed++;
    }
  }
  await saveIntegration(userId, 'apple_caldav', { ...saved, snapshots, lastSyncAt: new Date().toISOString() });
  res.json({ created, pushed, pulled, message: `iCloud 동기화 완료 · 새로 ${created}개 · 보냄 ${pushed}개 · 받아옴 ${pulled}개` });
});

export default router;
