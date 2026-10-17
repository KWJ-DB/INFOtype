// @ts-check
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import ical from 'node-ical';
import { Client, pool, resetDatabase, startServer } from './helpers.js';
import { saveIntegration } from '../server/lib/accounts.js';
import { syncIcloud } from '../server/lib/icloud-sync.js';
import { addDays, todayKST } from '../server/lib/dates.js';

/** In-memory stand-in for an iCloud CalDAV calendar. */
function fakeCalDav() {
  /** @type {Map<string, { url: string, data: string, etag: string }>} */
  const objects = new Map();
  const calendar = { url: 'https://caldav.example/cal/home/', displayName: '홈', calendarColor: '#FF2968FF' };
  const client = {
    async fetchCalendarObjects() { return [...objects.values()]; },
    async createCalendarObject({ filename, iCalString }) { objects.set(filename, { url: calendar.url + filename, data: iCalString, etag: '1' }); return { ok: true }; },
    async updateCalendarObject({ calendarObject }) { for (const [k, o] of objects) if (o.url === calendarObject.url) objects.set(k, { ...calendarObject }); return { ok: true }; },
    async deleteCalendarObject({ calendarObject }) { for (const [k, o] of objects) if (o.url === calendarObject.url) objects.delete(k); return { ok: true }; },
  };
  const find = (/** @type {string} */ uidPart) => [...objects.entries()].find(([, o]) => o.data.includes(uidPart));
  return { objects, find, open: async () => ({ client: /** @type {any} */ (client), calendars: [/** @type {any} */ (calendar)] }) };
}

/** @type {import('node:http').Server} */
let server;
/** @type {string} */
let base;
before(async () => {
  await resetDatabase();
  ({ server, base } = await startServer());
});
after(async () => {
  server.close();
  await pool.end();
});

test('two-way iCloud sync: push, pull edits, completion and remote deletes', async () => {
  const c = new Client(base);
  const userId = await c.login();
  await saveIntegration(userId, 'apple_caldav', { email: 'me@icloud.com', password: 'xxxx', writeCalendarUrl: 'https://caldav.example/cal/home/' });
  const cal = fakeCalDav();
  const today = todayKST();

  const task = (await c.post('/api/tasks', { title: '수학 숙제', due_date: addDays(today, 1), start_time: '19:00', duration_minutes: 60 })).data;
  const change = (await c.post('/api/weekly-schedule', { date: addDays(today, 2), title: '동아리 발표', category: '학교', start_time: '15:00', end_time: '16:00' })).data;
  await c.post('/api/ddays', { title: '기말고사', date: addDays(today, 20) });

  let r = /** @type {any} */ (await syncIcloud(userId, { open: cal.open }));
  assert.equal(r.created, 3);
  assert.equal(cal.objects.size, 3);

  // Edit the task in Apple Calendar → pulled into INFOtype.
  const [key, obj] = /** @type {any} */ (cal.find(`task-${task.id}`));
  cal.objects.set(key, { ...obj, data: obj.data.replace('SUMMARY:수학 숙제', 'SUMMARY:수학 숙제 (p.30까지)').replace('T190000', 'T200000') });
  r = await syncIcloud(userId, { open: cal.open });
  assert.equal(r.pulled, 1);
  const pulled = (await c.get('/api/tasks')).data.find((/** @type {any} */ t) => t.id === task.id);
  assert.equal(pulled.title, '수학 숙제 (p.30까지)');
  assert.equal(pulled.start_time, '20:00');

  // Edit in INFOtype → pushed to Apple.
  await c.patch(`/api/tasks/${task.id}`, { title: '수학 숙제 끝내기' });
  r = await syncIcloud(userId, { open: cal.open });
  assert.equal(r.pushed, 1);
  assert.match(/** @type {any} */ (cal.find(`task-${task.id}`))[1].data, /SUMMARY:수학 숙제 끝내기/);

  // Completing a task removes its event.
  await c.patch(`/api/tasks/${task.id}`, { completed: true });
  r = await syncIcloud(userId, { open: cal.open });
  assert.equal(r.removedRemote, 1);
  assert.equal(cal.find(`task-${task.id}`), undefined);

  // Deleting the schedule change in Apple Calendar deletes it in INFOtype.
  cal.objects.delete(/** @type {any} */ (cal.find(`change-${change.id}`))[0]);
  r = await syncIcloud(userId, { open: cal.open });
  assert.equal(r.removedLocal, 1);
  const changes = (await c.get(`/api/weekly-schedule?from=${today}&to=${addDays(today, 6)}`)).data;
  assert.equal(changes.length, 0);

  // Every remaining event parses as valid iCalendar.
  for (const o of cal.objects.values()) assert.ok(Object.values(ical.parseICS(o.data)).some((x) => x.type === 'VEVENT'));
});
