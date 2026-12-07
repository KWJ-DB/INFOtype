// @ts-check
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client, pool, resetDatabase, startServer } from './helpers.js';
import { addDays, mondayOf, studyDate, todayKST, weekdayOf } from '../server/lib/dates.js';
import { forgetSessions } from '../server/lib/session-store.js';

/** The student's day: until 4 a.m. it is still the day before (the default day-reset hour). */
const studyToday = () => studyDate(new Date(), 4);

/** Create an already-started academy block so QR homework prompts are eligible in this test. */
async function startAcademyForTest(client) {
  const weekday = new Date(`${todayKST()}T12:00:00Z`).getUTCDay();
  const r = await client.post('/api/recurring-events', {
    title: '테스트 학원', category: '학원', weekday, start_time: '00:00', end_time: '23:59',
  });
  assert.equal(r.status, 201);
  return r.data;
}


/** 그린램프 has given the newest user a seat just now (착석 needs it). */
async function glSeat() {
  const { saveIntegration } = await import('../server/lib/accounts.js');
  const userId = (await pool.query('SELECT id FROM users ORDER BY created_at DESC LIMIT 1')).rows[0].id;
  await saveIntegration(userId, 'greenlamp', { seat: { at: new Date().toISOString(), seat: 'C.S05', room: '클래스룸1' } });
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

test('health and auth status', async () => {
  const c = new Client(base);
  const health = await c.get('/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.database, 'connected');
  const status = await c.get('/api/auth/status');
  assert.equal(status.data.registrationOpen, true);
  assert.equal(status.data.authenticated, false);
  assert.ok(status.data.csrfToken);
});

test('protected routes require a session and CSRF token', async () => {
  const c = new Client(base);
  assert.equal((await c.get('/api/tasks')).status, 401);
  await c.login();
  const token = c.csrf;
  c.csrf = '';
  assert.equal((await c.post('/api/tasks', { title: 'x' })).status, 403);
  c.csrf = token;
  assert.equal((await c.post('/api/tasks', { title: 'x' })).status, 201);
});

test('registration validates consent and allows separate additional accounts', async () => {
  const c = new Client(base);
  const status = await c.get('/api/auth/status');
  assert.equal(status.data.registrationOpen, true);
  // Once a first account exists, the setup secret is not needed for a separate account.
  const firstExtra = await c.post('/api/auth/register', { name: '김선생', phone: '010-1111-2222', dob: '1990-03-01', setupSecret: 'not-required-for-additional-users', agreeTerms: true });
  assert.equal(firstExtra.status, 201);
  const noConsent = await c.post('/api/auth/register', { name: '김선생', phone: '010-2222-3333', dob: '1990-03-01' });
  assert.equal(noConsent.status, 400);
  assert.match(noConsent.data.error, /동의/);
  const another = await c.post('/api/auth/register', { name: '다른 계정', phone: '010-3333-4444', dob: '1990-03-01', agreeTerms: true });
  assert.equal(another.status, 201);
});

test('tasks: validation, CRUD and isolation between users', async () => {
  const a = new Client(base);
  await a.login();
  const invalid = await a.post('/api/tasks', { title: '', due_date: '2026-02-30' });
  assert.equal(invalid.status, 400);
  const created = await a.post('/api/tasks', { title: '원안 검토', due_date: todayKST(), duration_minutes: 45, priority: 'high' });
  assert.equal(created.status, 201);
  const id = created.data.id;
  const patched = await a.patch(`/api/tasks/${id}`, { completed: true });
  assert.equal(patched.data.completed, true);

  const b = new Client(base);
  await b.login();
  assert.equal((await b.patch(`/api/tasks/${id}`, { title: 'hack' })).status, 404);
  assert.equal((await b.del(`/api/tasks/${id}`)).status, 404);
  assert.equal((await b.get('/api/tasks')).data.length, 0);
  assert.equal((await a.del(`/api/tasks/${id}`)).status, 200);
});

test('timetable, weekly changes, free time and auto placement', async () => {
  const c = new Client(base);
  await c.login();
  const monday = mondayOf(addDays(todayKST(), 7)); // next week, so "now" never trims the day
  await c.patch('/api/settings', { dayStart: '08:00', dayEnd: '18:00', travelBufferMinutes: 0, autoDinner: false, homeTripAt: '' });
  const lesson = await c.put('/api/timetable', { weekday: 1, period: 1, subject: '정보', grade_level: 2, class_name: '3반' });
  assert.equal(lesson.status, 200);
  await c.put('/api/timetable', { weekday: 1, period: 2, subject: '정보', grade_level: 1, class_name: '1반', start_time: '10:00', end_time: '10:50' });
  await c.post('/api/recurring-events', { title: '교과 협의회', weekday: 1, start_time: '15:00', end_time: '16:00', category: '회의' });
  await c.post('/api/weekly-schedule', { date: monday, title: '1교시 휴강', category: '휴강', start_time: '08:40', end_time: '09:30' });

  const week = await c.get(`/api/schedule/week?from=${monday}&external=0`);
  assert.equal(week.status, 200);
  const day = week.data.days[0];
  const first = day.blocks.find((/** @type {any} */ b) => b.kind === 'lesson' && b.period === 1);
  assert.equal(first.cancelled, true, 'period 1 is cancelled by the 휴강 change');
  assert.equal(first.start, 8 * 60 + 40, 'default bell schedule fills the time');
  assert.deepEqual(day.free[0], [480, 600], 'cancelled lesson frees 08:00–10:00');

  await c.post('/api/tasks', { title: '채점', due_date: monday, duration_minutes: 90 });
  const placed = await c.post('/api/tasks/auto-place', { from: monday, to: addDays(monday, 4) });
  assert.deepEqual(placed.data.placed.map((/** @type {any} */ p) => [p.start_time, p.minutes]), [['08:00', 90]], 'fits whole in the free 08:00–10:00');
});

test('A/B rotating timetable selects the correct fixed lessons by anchor week', async () => {
  const c = new Client(base);
  await c.login();
  const mondayA = mondayOf(addDays(todayKST(), 28));
  const mondayB = addDays(mondayA, 7);
  const savedSettings = await c.patch('/api/settings', { dayStart: '08:00', dayEnd: '18:00', timetableCycleStart: mondayA });
  assert.equal(savedSettings.status, 200);
  assert.equal((await c.get('/api/me')).data.settings.timetableCycleStart, mondayA);
  for (const lesson of [
    { weekday: 1, period: 1, subject: '매주 조회', week_pattern: 'every' },
    { weekday: 1, period: 2, subject: '매주 국어', week_pattern: 'every' },
    { weekday: 1, period: 2, subject: 'A주 수학', week_pattern: 'A' },
    { weekday: 1, period: 2, subject: 'B주 과학', week_pattern: 'B' },
  ]) {
    const saved = await c.put('/api/timetable', lesson);
    assert.equal(saved.status, 200);
    assert.equal(saved.data.week_pattern, lesson.week_pattern);
  }
  const stored = (await c.get('/api/timetable')).data;
  assert.equal(stored.length, 4);
  assert.ok(stored.some((x) => x.week_pattern === 'A' && x.subject === 'A주 수학'));
  assert.ok(stored.some((x) => x.week_pattern === 'B' && x.subject === 'B주 과학'));
  const a = (await c.get(`/api/schedule/week?from=${mondayA}&external=0`)).data.days[0].blocks;
  const b = (await c.get(`/api/schedule/week?from=${mondayB}&external=0`)).data.days[0].blocks;
  assert.ok(a.some((x) => x.title === 'A주 수학'), JSON.stringify({ mondayA, day: (await c.get(`/api/schedule/week?from=${mondayA}&external=0`)).data.days[0], stored }));
  assert.ok(!a.some((x) => x.title === 'B주 과학'));
  assert.ok(!a.some((x) => x.title === '매주 국어'), 'the A-week cell overrides its every-week fallback');
  assert.ok(b.some((x) => x.title === 'B주 과학'));
  assert.ok(!b.some((x) => x.title === 'A주 수학'));
  assert.ok(!b.some((x) => x.title === '매주 국어'), 'the B-week cell overrides its every-week fallback');
  assert.ok(a.some((x) => x.title === '매주 조회'));
  assert.ok(b.some((x) => x.title === '매주 조회'));
});

test('휴강 empties the slot, 보강 moves the class to a free period, and 휴강 can be undone', async () => {
  const c = new Client(base);
  await c.login();
  const monday = mondayOf(addDays(todayKST(), 14));
  const tuesday = addDays(monday, 1);
  await c.patch('/api/settings', { dayStart: '08:00', dayEnd: '18:00' });
  await c.put('/api/timetable', { weekday: 1, period: 1, subject: '정보' });
  await c.put('/api/timetable', { weekday: 2, period: 5, subject: '체육' });

  const cancel = await c.post('/api/weekly-schedule', { date: monday, title: '정보', category: '휴강', start_time: '08:40', end_time: '09:25' });
  assert.equal(cancel.status, 201);
  let day = (await c.get(`/api/schedule/week?from=${monday}&external=0`)).data.days[0];
  const cancelled = day.blocks.find((/** @type {any} */ b) => b.kind === 'lesson' && b.period === 1);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.cancelEntryId, cancel.data.id, 'the lesson points at the 휴강 entry that cancels it');
  assert.ok(day.free.some(([s, e]) => s <= 8 * 60 + 40 && e >= 9 * 60 + 25), 'the emptied slot is free time');

  const free = await c.get(`/api/schedule/free-periods?date=${tuesday}`);
  assert.equal(free.status, 200);
  assert.ok(!free.data.some((/** @type {any} */ p) => p.period === 5), 'a busy class period is not offered');
  assert.ok(free.data.some((/** @type {any} */ p) => p.period === 1), 'an empty period is offered');

  const makeup = await c.post('/api/weekly-schedule', { date: tuesday, title: '정보 보강', category: '보강', start_time: '08:40', end_time: '09:25', location: '과학실' });
  assert.equal(makeup.status, 201);
  const next = (await c.get(`/api/schedule/free-periods?date=${tuesday}`)).data;
  assert.ok(!next.some((/** @type {any} */ p) => p.period === 1), 'the make-up period is taken now');

  // 학원 (recurring) can be cancelled for one date too
  const academy = await c.post('/api/recurring-events', { title: '수학학원', weekday: 1, start_time: '17:00', end_time: '18:00', category: '학원' });
  const off = await c.post('/api/weekly-schedule', { date: monday, title: '수학학원', category: '휴강', start_time: '17:00', end_time: '18:00' });
  assert.equal(off.status, 201);
  day = (await c.get(`/api/schedule/week?from=${monday}&external=0`)).data.days[0];
  const acad = day.blocks.find((/** @type {any} */ b) => b.kind === 'recurring' && b.id === academy.data.id);
  assert.equal(acad.cancelled, true, 'a 휴강 entry cancels the 학원 on that date');
  assert.equal(acad.cancelEntryId, off.data.id);
  await c.del(`/api/weekly-schedule/${off.data.id}`);
  await c.del(`/api/recurring-events/${academy.data.id}`);

  await c.del(`/api/weekly-schedule/${cancel.data.id}`);
  day = (await c.get(`/api/schedule/week?from=${monday}&external=0`)).data.days[0];
  assert.equal(day.blocks.find((/** @type {any} */ b) => b.kind === 'lesson' && b.period === 1).cancelled, false, 'deleting 휴강 brings the class back');
});

test('gradebook end to end with rubric and CSV export', async () => {
  const c = new Client(base);
  await c.login();
  const book = await c.post('/api/gradebooks', { title: '정보 2학기', subject: '정보', class_label: '2-3', school_year: 2, semester: 2 });
  assert.equal(book.status, 201);
  const id = book.data.book.id;
  assert.equal(book.data.items.length, 2);
  const [written, perf] = book.data.items;
  // Turn the performance item into a rubric item worth 20 points.
  const rubric = [
    { criterion: '알고리즘 설계', levels: [{ label: '우수', points: 10 }, { label: '보통', points: 6 }, { label: '미흡', points: 3 }] },
    { criterion: '코드 품질', levels: [{ label: '우수', points: 10 }, { label: '미흡', points: 4 }] },
  ];
  const withRubric = await c.patch(`/api/gradebooks/${id}/items/${perf.id}`, { rubric });
  assert.equal(withRubric.data.items.find((/** @type {any} */ i) => i.id === perf.id).max_score, 20);
  const roster = await c.post(`/api/gradebooks/${id}/students`, { students: [{ number: 1, name: '가나다' }, { number: 2, name: '라마바' }] });
  const byName = (/** @type {string} */ n) => roster.data.students.find((/** @type {any} */ s) => s.name === n);
  assert.ok(byName('나'), 'a personal row is created automatically');
  const [s1, s2] = [byName('가나다'), byName('라마바')];
  const over = await c.put(`/api/gradebooks/${id}/scores`, { scores: [{ student_id: s1.id, item_id: written.id, score: 101 }] });
  assert.equal(over.status, 400);
  const scored = await c.put(`/api/gradebooks/${id}/scores`, {
    scores: [
      { student_id: s1.id, item_id: written.id, score: 92 },
      { student_id: s1.id, item_id: perf.id, rubric_levels: { 0: 0, 1: 0 } },
      { student_id: s2.id, item_id: written.id, score: 70 },
      { student_id: s2.id, item_id: perf.id, rubric_levels: { 0: 1, 1: 1 } },
    ],
  });
  const rows = scored.data.computed.rows;
  const r1 = rows.find((/** @type {any} */ r) => r.student_id === s1.id);
  const r2 = rows.find((/** @type {any} */ r) => r.student_id === s2.id);
  assert.equal(r1.total, 95.2); // 92*0.6 + 20/20*40
  assert.equal(r1.letter, 'A');
  assert.equal(r2.total, 62); // 70*0.6 + 10/20*40
  assert.equal(r2.letter, 'D');
  const csv = await c.get(`/api/gradebooks/${id}/export.csv`);
  assert.equal(csv.status, 200);
  assert.ok(String(csv.data).replace(/^\uFEFF/, '').startsWith('번호,이름'));
  const list = await c.get('/api/gradebooks');
  assert.equal(list.data.length, 1);
});

test('projects with dated logs, memos with drawings, search', async () => {
  const c = new Client(base);
  await c.login();
  const p = await c.post('/api/projects', { title: '라즈베리파이 자율주행차', category: '학교' });
  const log = await c.post(`/api/projects/${p.data.id}/logs`, { kind: 'code', language: 'python', note: 'print("hi")', progress: 30 });
  assert.equal(log.status, 201);
  const detail = await c.get(`/api/projects/${p.data.id}`);
  assert.equal(detail.data.project.progress, 30);
  assert.equal(detail.data.logs.length, 1);
  const memo = await c.post('/api/memos', { title: '아이디어', drawing: { width: 300, height: 200, strokes: [{ tool: 'pen', color: '#000000', size: 3, points: [[1, 2, 0.5], [3, 4, 0.5]] }] } });
  assert.equal(memo.status, 201);
  const empty = await c.post('/api/memos', {});
  assert.equal(empty.status, 400);
  const found = await c.get('/api/search?q=' + encodeURIComponent('자율'));
  assert.ok(found.data.some((/** @type {any} */ r) => r.type === 'project'));
});

/**
 * A stand-in for Google Drive: records what the server asks Drive to do, so uploads,
 * links and deletes can be checked without the network.
 */
async function fakeDrive(/** @type {string} */ userId) {
  const { saveIntegration } = await import('../server/lib/accounts.js');
  const drive = await import('../server/lib/drive.js');
  await saveIntegration(userId, 'google', { access_token: 't', refresh_token: 'r', expiry_date: Date.now() + 3_600_000 });
  /** @type {Record<string, any>} */
  const files = {
    f1: { id: 'f1', name: '보고서.pdf', mimeType: 'application/pdf', size: '1234', webViewLink: 'https://drive.google.com/file/d/f1/view', parents: ['folder1'] },
    stray: { id: 'stray', name: '남의파일.txt', mimeType: 'text/plain', size: '5', webViewLink: 'https://drive.google.com/file/d/stray/view', parents: ['elsewhere'] },
  };
  /** @type {any[]} */
  const calls = [];
  drive.hooks.api = () => ({
    files: {
      create: async (/** @type {any} */ a) => (calls.push(['create', a.requestBody.name]), { data: { id: 'folder1' } }),
      get: async (/** @type {any} */ a) => {
        if (a.fileId === 'folder1') return { data: { id: 'folder1', trashed: false } };
        if (!files[a.fileId]) throw Object.assign(new Error('File not found'), { code: 404 });
        return { data: files[a.fileId] };
      },
      update: async (/** @type {any} */ a) => (calls.push(['trash', a.fileId]), { data: {} }),
    },
  });
  drive.hooks.fetch = async (/** @type {any} */ url, /** @type {any} */ init) => {
    calls.push(['session', String(url), init.headers, JSON.parse(init.body)]);
    return new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/drive/v3/files?upload_id=abc' } });
  };
  return calls;
}

test('files go straight to Google Drive: session, register, link, delete, legacy cleanup', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const a = await c.post('/api/assessments', { title: '프로그래밍 수행평가', subject: '정보', deadline: addDays(todayKST(), 10), report_required: true });
  assert.equal(a.status, 201);

  // Without Drive the upload is refused with a clear, actionable code.
  const none = await c.post('/api/files/upload-session', { name: '보고서.pdf', mime: 'application/pdf', size: 1234 });
  assert.equal(none.status, 409);
  assert.equal(none.data.code, 'DRIVE_NOT_CONNECTED');
  assert.equal((await c.get('/api/files/drive-status')).data.connected, false);

  const calls = await fakeDrive(userId);
  assert.equal((await c.get('/api/files/drive-status')).data.connected, true);

  // 1) the server only creates an upload session; the browser sends the bytes to Drive
  const session = await c.post('/api/files/upload-session', { name: '보고서.pdf', mime: 'application/pdf', size: 1234 });
  assert.equal(session.status, 200);
  assert.match(session.data.uploadUrl, /^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files\?upload_id=/);
  const made = calls.find((x) => x[0] === 'session');
  assert.equal(made[2]['X-Upload-Content-Length'], '1234');
  assert.ok(made[2].Origin, 'Origin is sent so the browser may PUT to the session URL');
  assert.deepEqual(made[3].parents, ['folder1']);
  assert.ok(calls.some((x) => x[0] === 'create' && x[1] === 'INFOtype'), 'the INFOtype folder is created once');

  assert.equal((await c.post('/api/files/upload-session', { name: 'virus.exe', size: 2 })).status, 400);
  assert.equal((await c.post('/api/files/upload-session', { name: 'huge.bin', size: 3 * 1024 * 1024 * 1024 })).status, 400);

  // 2) after the upload the browser reports the Drive file id
  const done = await c.post('/api/files/complete', { drive_file_id: 'f1', assessment_id: a.data.id, kind: 'report' });
  assert.equal(done.status, 201);
  assert.equal(done.data.original_name, '보고서.pdf');
  assert.equal(done.data.drive_link, 'https://drive.google.com/file/d/f1/view');
  assert.equal(done.data.legacy, false);
  assert.equal((await c.post('/api/files/complete', { drive_file_id: 'f1', assessment_id: a.data.id, kind: 'report' })).status, 201, 'reporting twice does not duplicate');
  assert.equal((await c.get(`/api/files?assessment=${a.data.id}`)).data.length, 1);
  assert.equal((await c.post('/api/files/complete', { drive_file_id: 'stray' })).status, 400, 'only files in the INFOtype folder count');
  assert.equal((await c.post('/api/files/complete', { drive_file_id: 'missing' })).status, 404);
  assert.equal((await c.patch(`/api/assessments/${a.data.id}`, { status: 'submitted' })).status, 200);

  // a Drive file added by link is never trashed by INFOtype
  const linked = await c.post('/api/files/link', { drive_file_id: 'stray' });
  assert.equal(linked.status, 201);
  assert.equal((await c.del(`/api/files/${linked.data.id}`)).status, 200);
  assert.ok(!calls.some((x) => x[0] === 'trash' && x[1] === 'stray'));

  // an uploaded one goes to the Drive trash
  assert.equal((await c.del(`/api/files/${done.data.id}`)).status, 200);
  assert.ok(calls.some((x) => x[0] === 'trash' && x[1] === 'f1'));

  // old server-stored files can be listed and cleared without touching Drive entries
  await pool.query(`INSERT INTO files(id,user_id,original_name,stored_name,storage_path,mime_type,size,created_at) VALUES(gen_random_uuid(),$1,'옛파일.txt','x','x','text/plain',10,now())`, [userId]);
  await c.post('/api/files/link', { drive_file_id: 'f1' });
  const legacy = await c.get('/api/files/legacy');
  assert.equal(legacy.data.count, 1);
  assert.equal((await c.del('/api/files/legacy')).data.removed, 1);
  const left = await c.get('/api/files');
  assert.equal(left.data.length, 1);
  assert.equal(left.data[0].legacy, false);
  const { hooks } = await import('../server/lib/drive.js');
  hooks.fetch = (input, init) => globalThis.fetch(input, init);
});

test('a project is a page: icon and block body are saved, validated and kept out of the list', async () => {
  const c = new Client(base);
  await c.login();
  const project = (await c.post('/api/projects', { title: '노션처럼', icon: 'car' })).data;
  assert.equal(project.icon, 'car');
  assert.deepEqual(project.content, []);

  const blocks = [
    { id: 'a1', type: 'h1', text: '목표' },
    { id: 'a2', type: 'todo', text: '카메라 보정', checked: true },
    { id: 'a3', type: 'code', text: 'print(1)' },
    { id: 'a4', type: 'divider' },
  ];
  const saved = await c.patch(`/api/projects/${project.id}`, { content: blocks });
  assert.equal(saved.status, 200);
  const detail = (await c.get(`/api/projects/${project.id}`)).data.project;
  assert.equal(detail.content.length, 4);
  assert.equal(detail.content[1].checked, true);
  assert.equal(detail.content[3].text, '', 'missing text defaults to empty');

  assert.equal((await c.patch(`/api/projects/${project.id}`, { content: [{ id: 'x', type: 'script', text: '' }] })).status, 400, 'unknown block type');
  assert.equal((await c.patch(`/api/projects/${project.id}`, { content: [{ id: 'x', type: 'text', text: 'a'.repeat(20001) }] })).status, 400, 'block too long');
  assert.equal((await c.patch(`/api/projects/${project.id}`, { title: '이름만 바꿔도 본문은 그대로' })).status, 200);
  assert.equal((await c.get(`/api/projects/${project.id}`)).data.project.content.length, 4);

  const list = (await c.get('/api/projects')).data;
  const row = list.find((/** @type {any} */ r) => r.id === project.id);
  assert.ok(row && !('content' in row) && !('share_token' in row), 'the list leaves out the body and the token');
  assert.equal(row.shared, false);

  await c.post(`/api/projects/${project.id}/share`, {});
  assert.equal((await c.get('/api/projects')).data.find((/** @type {any} */ r) => r.id === project.id).shared, true);
  const token = (await c.get(`/api/projects/${project.id}`)).data.project.share_token;
  const pub = await (await fetch(`${base}/api/share/${token}`)).json();
  assert.equal(pub.project.icon, 'car');
  assert.equal(pub.project.content[0].text, '목표', 'the shared page shows the body');
});

test('a project shared by link is public and read-only, with its files, until sharing is turned off', async () => {
  const c = new Client(base);
  const userId = await c.login();
  await fakeDrive(userId);
  const drive = await import('../server/lib/drive.js');
  const { Readable } = await import('node:stream');
  const fake = drive.hooks.api;
  // Let the stand-in Drive hand out file bytes too.
  drive.hooks.api = (/** @type {any} */ auth) => {
    const api = fake(auth);
    const get = api.files.get;
    api.files.get = async (/** @type {any} */ a, /** @type {any} */ o) => (a.alt === 'media' ? { data: Readable.from([Buffer.from('PDFDATA')]) } : get(a, o));
    return api;
  };

  const project = (await c.post('/api/projects', { title: '공유할 프로젝트', description: '설명입니다' })).data;
  await c.post(`/api/projects/${project.id}/logs`, { note: '첫 기록입니다' });
  await c.post('/api/tasks', { title: '비공개 할 일', project_id: project.id });
  const file = (await c.post('/api/files/link', { drive_file_id: 'f1', project_id: project.id })).data;

  assert.equal((await fetch(`${base}/api/share/not-a-real-token-not-a-real-token-1234`)).status, 404, 'unknown token');
  const on = await c.post(`/api/projects/${project.id}/share`, {});
  assert.equal(on.status, 200);
  const token = on.data.share_token;
  assert.match(token, /^[A-Za-z0-9_-]{32}$/);
  assert.equal((await c.post(`/api/projects/${project.id}/share`, {})).data.share_token, token, 'turning it on again keeps the link');

  // No cookies here: this is what a visitor sees.
  const page = await fetch(`${base}/api/share/${token}`);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  const raw = await page.text();
  const data = JSON.parse(raw);
  assert.equal(data.project.title, '공유할 프로젝트');
  assert.equal(data.logs.length, 1);
  assert.equal(data.files[0].name, '보고서.pdf');
  assert.ok(!raw.includes('비공개 할 일') && !raw.includes('user_id'), 'tasks and owner details stay private');

  const bytes = await fetch(`${base}/api/share/${token}/files/${file.id}`);
  assert.equal(bytes.status, 200);
  assert.equal(await bytes.text(), 'PDFDATA');
  assert.match(bytes.headers.get('content-disposition') || '', /^inline/);
  const download = await fetch(`${base}/api/share/${token}/files/${file.id}?download=1`);
  assert.match(download.headers.get('content-disposition') || '', /^attachment/);
  assert.equal((await fetch(`${base}/api/share/${token}/files/00000000-0000-4000-8000-000000000000`)).status, 404);

  // A new link replaces the old one; turning sharing off ends it.
  const renewed = (await c.post(`/api/projects/${project.id}/share`, { renew: true })).data.share_token;
  assert.notEqual(renewed, token);
  assert.equal((await fetch(`${base}/api/share/${token}`)).status, 404, 'the old link stops working');
  assert.equal((await fetch(`${base}/api/share/${renewed}`)).status, 200);
  assert.equal((await c.del(`/api/projects/${project.id}/share`)).status, 200);
  assert.equal((await fetch(`${base}/api/share/${renewed}`)).status, 404);
  assert.equal((await fetch(`${base}/api/share/${renewed}/files/${file.id}`)).status, 404);
});

test('calendar export and subscription feed', async () => {
  const c = new Client(base);
  await c.login();
  await c.post('/api/tasks', { title: '학부모 상담', due_date: todayKST(), start_time: '16:00' });
  const feed = await c.get('/api/calendar/feed');
  const path = new URL(feed.data.url).pathname;
  const anon = new Client(base);
  const ics = await anon.get(path);
  assert.equal(ics.status, 200);
  assert.match(String(ics.data), /SUMMARY:학부모 상담/);
  assert.equal((await anon.get('/calendar/feed/not-a-real-token-123456789.ics')).status, 404);
});

test('15 minutes between plans and a 30-minute dinner are kept clear', async () => {
  const c = new Client(base);
  await c.login();
  const monday = mondayOf(addDays(todayKST(), 14));
  await c.patch('/api/settings', { dayStart: '16:00', dayEnd: '22:00', travelBufferMinutes: 15, autoDinner: true, homeTripAt: '' });
  await c.post('/api/weekly-schedule', { date: monday, title: '손샘', category: '학원', start_time: '17:00', end_time: '18:00' });
  const day = (await c.get(`/api/schedule/week?from=${monday}&days=1&external=0`)).data.days[0];
  const dinner = day.blocks.find((/** @type {any} */ b) => b.kind === 'meal');
  assert.equal(dinner.start, 18 * 60 + 15, 'dinner right after the academy, with travel time');
  assert.deepEqual(day.free.slice(0, 2), [[960, 1005], [1140, 1320]], 'free time stops 15 minutes before and starts 15 minutes after each plan');
  // Going home at 01:00 takes 30 minutes: nothing is planned after leaving.
  await c.patch('/api/settings', { dayStart: '16:00', dayEnd: '02:00', homeTripAt: '01:00', homeTripMinutes: 30 });
  const night = (await c.get(`/api/schedule/week?from=${monday}&days=1&external=0`)).data.days[0];
  const trip = night.blocks.find((/** @type {any} */ b) => b.kind === 'trip');
  assert.deepEqual([trip.start, trip.end], [25 * 60, 25 * 60 + 30]);
  assert.equal(night.free.at(-1)[1], 25 * 60 - 15, 'free time ends 15 minutes before leaving');
  await c.patch('/api/settings', { travelBufferMinutes: 0, autoDinner: false, homeTripAt: '' });
});

test('a day can end after midnight (07:00–02:00)', async () => {
  const c = new Client(base);
  await c.login();
  const r = await c.patch('/api/settings', { dayStart: '07:00', dayEnd: '02:00', dayResetHour: 1, travelBufferMinutes: 0, autoDinner: false, homeTripAt: '' });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.dayEnd, '02:00');
  assert.equal(r.data.settings.dayResetHour, 2, 'the day must not roll over before it ends');
  assert.equal((await c.patch('/api/settings', { dayEnd: '07:00' })).status, 400);

  const day = addDays(todayKST(), 14);
  await c.post('/api/tasks', { title: '야간 공부', due_date: day, start_time: '01:00', duration_minutes: 30 });
  const week = await c.get(`/api/schedule/week?from=${day}&days=1&external=0`);
  const d = week.data.days[0];
  const task = d.blocks.find((/** @type {any} */ b) => b.kind === 'task');
  assert.equal(task.start, 25 * 60, '01:00 is the late night of that day');
  const last = d.free[d.free.length - 1];
  assert.equal(last[1], 26 * 60, 'free time runs until 02:00');
  await c.patch('/api/settings', { dayStart: '07:00', dayEnd: '23:59', dayResetHour: 4 });
});

test('dashboard summary', async () => {
  const c = new Client(base);
  await c.login();
  await c.post('/api/tasks', { title: '오늘 할 일', due_date: todayKST(4) }); // the study day rolls over at 04:00
  const d = await c.get('/api/dashboard');
  assert.equal(d.status, 200);
  assert.equal(d.data.todayTasks.length, 1);
  const me = await c.get('/api/me');
  assert.equal(me.data.settings.dayResetHour, 4);
  assert.equal(me.data.settings.role, undefined);
  assert.equal((await c.patch('/api/settings', { dayResetHour: 3, periods: [{ period: 1, start: '09:00', end: '09:45' }] })).status, 200);
  assert.equal((await c.patch('/api/settings', { dayStart: '20:00', dayEnd: '08:00' })).status, 400);
});

test('study timer sessions, stats and streak', async () => {
  const c = new Client(base);
  await c.login();
  const end = new Date();
  const start = new Date(end.getTime() - 50 * 60000);
  const s = await c.post('/api/study/sessions', { subject: '수학', started_at: start.toISOString(), ended_at: end.toISOString() });
  assert.equal(s.status, 201);
  assert.equal(s.data.minutes, 50);
  const future = await c.post('/api/study/sessions', { subject: '수학', started_at: end.toISOString(), ended_at: new Date(end.getTime() + 3 * 3600000).toISOString() });
  assert.equal(future.status, 400);
  const stats = await c.get('/api/study/stats');
  assert.equal(stats.data.todayMinutes, 50);
  assert.equal(stats.data.streak, 1);
  assert.equal(stats.data.todaySubjects[0].subject, '수학');
  assert.equal(stats.data.goalMinutes, 180);
});

test('d-days keep a single pinned item', async () => {
  const c = new Client(base);
  await c.login();
  await c.post('/api/ddays', { title: '중간고사', date: addDays(todayKST(), 20), pinned: true });
  await c.post('/api/ddays', { title: '수능', date: addDays(todayKST(), 300), pinned: true });
  const list = (await c.get('/api/ddays')).data;
  assert.equal(list.filter((/** @type {any} */ d) => d.pinned).length, 1);
  assert.equal(list[0].title, '수능');
});

test('split a workbook into daily tasks', async () => {
  const c = new Client(base);
  await c.login();
  const from = addDays(todayKST(), 1);
  const preview = await c.post('/api/study/split/preview', { title: '수학 문제집', start: 1, end: 30, from, to: addDays(from, 9), weekdays: [0, 1, 2, 3, 4, 5, 6] });
  assert.equal(preview.data.length, 10);
  assert.equal(preview.data[0].title, '수학 문제집 p.1–3');
  const made = await c.post('/api/study/split', { title: '수학 문제집', start: 1, end: 30, from, to: addDays(from, 9), weekdays: [0, 1, 2, 3, 4, 5, 6], subject: '수학' });
  assert.equal(made.data.created, 10);
  assert.equal((await c.get('/api/tasks')).data.length, 10);
});

test('recurring tasks, checklist, reflection and carry-over', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const t = await c.post('/api/tasks', { title: '영단어 30개', due_date: today, recurrence: 'daily', subtasks: [{ title: 'Day 1' }, { title: 'Day 2', done: true }] });
  assert.equal(t.data.subtasks.length, 2);
  const done = await c.patch(`/api/tasks/${t.data.id}`, { completed: true });
  assert.equal(done.data.next.due_date, addDays(today, 1));
  assert.equal(done.data.next.subtasks[1].done, false);
  await c.patch(`/api/tasks/${t.data.id}`, { completed: false });
  const again = await c.patch(`/api/tasks/${t.data.id}`, { completed: true });
  assert.equal(again.data.next, undefined, 'no duplicate next occurrence');
  await c.post('/api/tasks', { title: '못 끝낸 숙제', due_date: today });
  const daily = await c.get(`/api/daily/${today}`);
  assert.equal(daily.data.done.length, 1);
  assert.equal(daily.data.open.length, 1);
  const saved = await c.put(`/api/daily/${today}`, { mood: 4, reflection: '수학 집중 잘 됨' });
  assert.equal(saved.data.mood, 4);
  const moved = await c.post(`/api/daily/${today}/carry-over`, { to: addDays(today, 1) });
  assert.equal(moved.data.moved, 1);
});

test('quick links and backup export', async () => {
  const c = new Client(base);
  await c.login();
  assert.equal((await c.post('/api/links', { title: '나쁜 링크', url: 'javascript:alert(1)' })).status, 400);
  assert.equal((await c.post('/api/links', { title: 'EBSi', url: 'https://www.ebsi.co.kr' })).status, 201);
  const backup = await c.get('/api/export.json');
  assert.equal(backup.status, 200);
  assert.equal(backup.data.quick_links.length, 1);
  assert.ok(Array.isArray(backup.data.tasks));
});

test('saving works even if an old database kept a stale user_id foreign key', async () => {
  const fs = await import('node:fs');
  await pool.query('CREATE TABLE IF NOT EXISTS legacy_profiles (id uuid PRIMARY KEY)');
  await pool.query('ALTER TABLE assessments ADD CONSTRAINT legacy_user_fk FOREIGN KEY (user_id) REFERENCES legacy_profiles(id) NOT VALID');
  const c = new Client(base);
  await c.login();
  const body = { title: '옛 외래키 확인', subject: '국어', deadline: addDays(todayKST(), 5) };
  const before = await c.post('/api/assessments', body);
  assert.equal(before.status, 400);
  assert.equal(before.data.error, '연결하려는 항목을 찾을 수 없습니다.');

  await pool.query(fs.readFileSync(new URL('../server/migrations/004_drop_legacy_user_fks.sql', import.meta.url), 'utf8'));
  const after = await c.post('/api/assessments', body);
  assert.ok(after.status === 200 || after.status === 201, `saved (${after.status})`);
  await pool.query('DROP TABLE legacy_profiles CASCADE');
});

/** Fake NEIS: `rows[endpoint][classKey]` -> rows; records every request. */
function fakeNeis(/** @type {Record<string, Record<string, any[]>>} */ data) {
  const original = globalThis.fetch;
  /** @type {URL[]} */
  const seen = [];
  globalThis.fetch = /** @type {any} */ (async (/** @type {any} */ input, /** @type {any} */ init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'open.neis.go.kr') return original(input, init);
    seen.push(url);
    const endpoint = url.pathname.split('/').pop() || '';
    const p = url.searchParams;
    const want = `${p.get('GRADE') || '*'}|${p.get('CLASS_NM') || '*'}|${p.get('TI_FROM_YMD')}`;
    const rows = (data[endpoint] || {})[want] || (data[endpoint] || {})[`${p.get('GRADE') || '*'}|${p.get('CLASS_NM') || '*'}|*`] || [];
    const body = rows.length ? { [endpoint]: [{ head: [] }, { row: rows }] } : { RESULT: { CODE: 'INFO-200', MESSAGE: '해당하는 데이터가 없습니다.' } };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  });
  return { seen, restore: () => { globalThis.fetch = original; } };
}
const lesson = (/** @type {string} */ ymd, /** @type {number} */ period, /** @type {string} */ subject, cls = '3') => ({ ALL_TI_YMD: ymd, PERIO: String(period), ITRT_CNTNT: subject, CLASS_NM: cls });

test('NEIS timetable: class input is normalised ("3반", "03")', async () => {
  const { cleanNumber, classTimetable } = await import('../server/lib/neis.js');
  assert.equal(cleanNumber('3반'), '3');
  assert.equal(cleanNumber(' 03 '), '3');
  assert.equal(cleanNumber(10), '10');
  assert.equal(cleanNumber(''), '');

  const c = new Client(base);
  const userId = await c.login();
  const monday = mondayOf(addDays(todayKST(), 7));
  const ymd = monday.replaceAll('-', '');
  const school = { schoolOfficeCode: 'J10', schoolCode: '7010001', schoolName: '테스트고', schoolLevel: 'his', schoolGrade: '2', schoolClass: '3반' };
  // a school that stores "03" is found by the zero-padded retry
  const fake = fakeNeis({ hisTimetable: { [`2|03|${ymd}`]: [lesson(ymd, 1, '국어', '03'), lesson(ymd, 2, '수학', '03')] } });
  try {
    const tt = await classTimetable(userId, school, monday, addDays(monday, 4));
    assert.deepEqual(tt?.get(monday)?.map((l) => l.subject), ['국어', '수학']);
    assert.ok(fake.seen.some((u) => u.searchParams.get('CLASS_NM') === '3') && fake.seen.some((u) => u.searchParams.get('CLASS_NM') === '03'));
  } finally {
    fake.restore();
  }
});

test('school timetable: keeps 영어A, flags changes, adds lunch; 수행평가 차시', async () => {
  const c = new Client(base);
  await c.login();
  const monday = mondayOf(addDays(todayKST(), 14));
  const ymd = monday.replaceAll('-', '');
  await c.patch('/api/settings', { schoolOfficeCode: 'J10', schoolCode: '7010009', schoolName: '테스트고', schoolLevel: 'his', schoolGrade: '1', schoolClass: '7' });
  await c.put('/api/timetable', { weekday: 1, period: 1, subject: '영어A', start_time: null, end_time: null, room: '', grade_level: null, class_name: '', color: '' });
  await c.put('/api/timetable', { weekday: 1, period: 2, subject: '수학', start_time: null, end_time: null, room: '', grade_level: null, class_name: '', color: '' });
  const fake = fakeNeis({ hisTimetable: { [`1|7|${ymd}`]: [lesson(ymd, 1, '영어', '7'), lesson(ymd, 2, '과학', '7'), lesson(ymd, 3, '체육', '7')] } });
  try {
    const week = await c.get(`/api/schedule/week?from=${monday}&days=1&external=0`);
    const day = week.data.days[0];
    const lessons = day.blocks.filter((/** @type {any} */ b) => b.kind === 'lesson');
    assert.deepEqual(lessons.map((/** @type {any} */ b) => b.title), ['영어A', '과학', '체육']);
    assert.equal(lessons[0].changed, false);
    assert.equal(lessons[1].was, '수학');
    assert.deepEqual(day.timetableChanges.map((/** @type {any} */ x) => [x.period, x.type]), [[2, 'changed'], [3, 'added']]);
    // Only periods 1-3 that day: no 5th/6th period, so no lunch break is shown.
    assert.equal(day.blocks.find((/** @type {any} */ b) => b.kind === 'lunch'), undefined);
    assert.equal(lessons[0].start, 8 * 60 + 40);
    assert.equal(lessons[0].end, 9 * 60 + 25);

    const a = (await c.post('/api/assessments', { title: '발표 수행', subject: '영어', deadline: addDays(monday, 5) })).data;
    const s1 = await c.post(`/api/assessments/${a.id}/sessions`, { date: monday, period: 1, memo: '대본 작성' });
    const s2 = await c.post(`/api/assessments/${a.id}/sessions`, { date: addDays(monday, 1) });
    assert.deepEqual([s1.data.session_no, s2.data.session_no], [1, 2]);
    const again = (await c.get(`/api/schedule/week?from=${monday}&days=2&external=0`)).data.days;
    // a session in a class period is shown on that lesson
    assert.ok(again[0].blocks.some((/** @type {any} */ b) => b.kind === 'lesson' && b.period === 1 && String(b.note).includes('1차시')));
    assert.ok(!again[0].blocks.some((/** @type {any} */ b) => b.kind === 'session'));
    assert.ok(again[1].allDay.some((/** @type {any} */ b) => b.kind === 'session' && b.title.includes('2차시')));
    await c.del(`/api/assessments/${a.id}/sessions/${s1.data.id}`);
    const detail = (await c.get(`/api/assessments/${a.id}`)).data;
    assert.deepEqual(detail.sessions.map((/** @type {any} */ x) => x.session_no), [1]);
  } finally {
    fake.restore();
  }
});

test('my own section names apply to school lessons', async () => {
  const c = new Client(base);
  await c.login();
  const monday = mondayOf(addDays(todayKST(), 21));
  const ymd = monday.replaceAll('-', '');
  await c.patch('/api/settings', { schoolOfficeCode: 'J10', schoolCode: '7010010', schoolName: '테스트고', schoolLevel: 'his', schoolGrade: '1', schoolClass: '8', subjectAliases: { 기가: '기가A' } });
  const fake = fakeNeis({ hisTimetable: { [`1|8|${ymd}`]: [lesson(ymd, 1, '기가', '8')] } });
  try {
    const day = (await c.get(`/api/schedule/week?from=${monday}&days=1&external=0`)).data.days[0];
    assert.equal(day.blocks.find((/** @type {any} */ b) => b.kind === 'lesson').title, '기가A');
  } finally {
    fake.restore();
  }
});

test('컴시간: EUC-KR search, section names (영어A/기가B) and changed lessons', async () => {
  const { encodeEucKr, parseWeek } = await import('../server/lib/comcigan.js');
  assert.equal(encodeEucKr('경신'), '%B0%E6%BD%C5');

  const names = [35, '국어', '국어A', '국어B', '문해력', '도덕', '사회', '사회A', '사회B', '사회C', '역사', '역사A', '역사B', '수학', '과학', '과학A', '과학B', '기가A', '기가B', '정보', '체육', '체육A', '체육B', '음악', '음악실', '미술', '영어', '영어A', '영어B', '영어C', '원어민', '한문', '중국어', '진로', '스포츠', '주제'];
  const regularDays = [[5, [6, 26042, 18030, 33050, 14023, 19033, 19033], [6, 21036, 26042, 5008, 1001, 13016, 24038], [6, 1001, 5008, 14023, 21036, 26042, 13016], [6, 17029, 13016, 22034, 1002, 6010, 14023], [6, 13016, 30047, 25040, 1002, 14023, 6010]]];
  const week = (/** @type {string} */ start, /** @type {any} */ days) => ({ 분리: 1000, 시작일: start, 자료492: names, 자료481: [3, [1, ...regularDays]], 자료147: [3, [1, days]] });
  // Tuesday periods 4–5 changed (기본: 국어,수학 → 수학,국어), period 6 removed
  const changedDays = [5, [6, 26042, 18030, 33050, 14023, 19033, 19033], [6, 21036, 26042, 5008, '>13016', '>1001', '>0'], regularDays[0][3], regularDays[0][4], regularDays[0][5]];
  const parsed = parseWeek(week('2026-10-19', changedDays), 1, 1);
  assert.ok(parsed);
  const mon = parsed.days.get('2026-10-19');
  assert.deepEqual(mon?.lessons.map((l) => l.subject), ['영어', '기가B', '진로', '과학', '정보', '정보']);
  const tue = parsed.days.get('2026-10-20');
  assert.deepEqual(tue?.lessons.filter((l) => l.changed).map((l) => [l.period, l.subject, l.was]), [[4, '수학', '국어'], [5, '국어', '수학']]);
  assert.deepEqual(tue?.removed, [{ period: 6, was: '음악실' }]);
  assert.equal(parseWeek(week('2026-10-19', changedDays), 1, 9), null);
  // Teacher names come from another 자료 list (code % 분리); shown where the subject has no section letter.
  const teachers = [50, ...Array.from({ length: 50 }, (_, i) => ['김*', '이선', '박*', '최*', '정*'][i % 5])];
  const withT = parseWeek({ ...week('2026-10-19', changedDays), 자료446: teachers }, 1, 1);
  assert.equal(withT?.days.get('2026-10-19')?.lessons[0].teacher, teachers[42].replace('*', ''));

  // end to end: lessons come from 컴시간 and flag the changes
  const c = new Client(base);
  await c.login();
  const monday = '2026-10-19';
  await c.patch('/api/settings', { comciganCode: '47675', schoolGrade: '1', schoolClass: '1' });
  const original = globalThis.fetch;
  globalThis.fetch = /** @type {any} */ (async (/** @type {any} */ input, /** @type {any} */ init) => {
    const url = new URL(String(input));
    if (url.hostname !== 'comci.net') return original(input, init);
    if (url.pathname === '/st') return new Response("<script>url:'./36179?17384l' sc_data('73629_',storage.sc,r,'0')</script>");
    const token = Buffer.from(url.search.slice(1), 'base64').toString();
    const body = token.endsWith('_0_1') ? week('2026-10-19', changedDays) : week('2026-10-26', regularDays[0]);
    return new Response(JSON.stringify(body) + '\u0000\u0000');
  });
  try {
    const res = await c.get(`/api/schedule/week?from=${monday}&days=2&external=0`);
    const tueDay = res.data.days[1];
    const lessons = tueDay.blocks.filter((/** @type {any} */ b) => b.kind === 'lesson');
    assert.equal(lessons[0].source, '컴시간');
    assert.deepEqual(tueDay.timetableChanges.map((/** @type {any} */ x) => [x.period, x.type]), [[4, 'changed'], [5, 'changed'], [6, 'removed']]);
    assert.equal(lessons.find((/** @type {any} */ b) => b.period === 4).was, '국어');
  } finally {
    globalThis.fetch = original;
    await c.patch('/api/settings', { comciganCode: '' });
  }
});

test('KakaoTalk messages carry a link back to the page', async () => {
  const { siteLink } = await import('../server/routes/kakao.js');
  const { saveIntegration } = await import('../server/lib/accounts.js');
  assert.ok(siteLink('/assessments/abc').endsWith('/assessments/abc'));
  assert.ok(siteLink('//evil.example').endsWith('/'));
  assert.ok(!siteLink('https://evil.example').includes('evil'));

  const c = new Client(base);
  const userId = await c.login();
  await saveIntegration(userId, 'kakao', { access_token: 'tok', expires_at: Date.now() + 3600_000 });
  const original = globalThis.fetch;
  /** @type {any[]} */
  const all = [];
  globalThis.fetch = /** @type {any} */ (async (/** @type {any} */ input, /** @type {any} */ init) => {
    if (!String(input).startsWith('https://kapi.kakao.com/')) return original(input, init);
    all.push(JSON.parse(new URLSearchParams(String(init.body)).get('template_object') || '{}'));
    return new Response('{"result_code":0}', { headers: { 'content-type': 'application/json' } });
  });
  try {
    const r = await c.post('/api/integrations/kakao/send', { text: '수행평가 공지', path: '/assessments/123' });
    assert.equal(r.status, 200);
    assert.equal(all[0].text, '수행평가 공지');
    // One message, no extra "다음" step: every part has the same open button.
    assert.equal(all.length, 1);
    assert.ok(all.every((m) => m.button_title === 'INFOtype 열기'));
    assert.ok(decodeURIComponent(all[0].link.web_url).endsWith('/open?to=/assessments/123'));
    assert.ok(all.every((m) => m.link.web_url.includes('/open?to=') && m.text.length <= 200));
  } finally {
    globalThis.fetch = original;
  }
});

test('saving needs a recent passkey check once the account has a passkey', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const ok = await c.patch('/api/settings', { dailyStudyGoal: 120 });
  assert.equal(ok.status, 200, 'no passkey yet: not locked out');
  await pool.query(
    `INSERT INTO passkeys(id,user_id,name,credential_id,public_key,counter,transports_json,created_at) VALUES(gen_random_uuid(),$1,'테스트','cred-step-up','AA',0,'[]',now())`,
    [userId],
  );
  const blocked = await c.patch('/api/settings', { dailyStudyGoal: 130 });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.code, 'PASSKEY_REQUIRED');
  const opts = await c.post('/api/auth/step-up/options');
  assert.equal(opts.status, 200);
  assert.equal(opts.data.allowCredentials[0].id, 'cred-step-up');
  await pool.query(`DELETE FROM passkeys WHERE credential_id='cred-step-up'`);
});

test('the page body asks for a fresh passkey check on every save', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const project = (await c.post('/api/projects', { title: '매번 확인' })).data;
  const body = { content: [{ id: 'a', type: 'text', text: '첫 저장' }] };
  assert.equal((await c.patch(`/api/projects/${project.id}`, body)).status, 200, 'no passkey yet: not locked out');

  await pool.query(
    `INSERT INTO passkeys(id,user_id,name,credential_id,public_key,counter,transports_json,created_at) VALUES(gen_random_uuid(),$1,'테스트','cred-fresh','AA',0,'[]',now())`,
    [userId],
  );
  // Pretend the passkey was just confirmed (what /auth/step-up/verify does after a real check).
  const sid = decodeURIComponent(c.cookie.split('=')[1]).slice(2).split('.')[0];
  const confirm = async () => {
    const now = Date.now();
    await pool.query(`UPDATE user_sessions SET sess=(sess::jsonb || jsonb_build_object('verifiedAt', $2::bigint, 'freshAt', $2::bigint))::json WHERE sid=$1`, [sid, now]);
    forgetSessions(sid); // the server keeps recent sessions in memory; it must see this change
  };
  await confirm();
  assert.equal((await c.patch(`/api/projects/${project.id}`, body)).status, 200, 'a fresh check lets one save through');
  const again = await c.patch(`/api/projects/${project.id}`, { content: [{ id: 'a', type: 'text', text: '두 번째' }] });
  assert.equal(again.status, 403, 'the check was used up by the first save');
  assert.equal(again.data.code, 'PASSKEY_REQUIRED');
  assert.equal((await c.patch(`/api/projects/${project.id}`, { title: '이름은 10분 안에는 괜찮아요' })).status, 200, 'other edits keep the normal 10-minute window');
  assert.equal((await c.get(`/api/projects/${project.id}`)).data.project.content[0].text, '첫 저장', 'the refused save changed nothing');

  await confirm();
  assert.equal((await c.patch(`/api/projects/${project.id}`, { content: [{ id: 'a', type: 'text', text: '세 번째' }] })).status, 200, 'confirming again allows the next save');
  await pool.query(`DELETE FROM passkeys WHERE credential_id='cred-fresh'`);
});

test('a log is a page: block body, video and bookmark blocks, and a fresh passkey per body save', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const project = (await c.post('/api/projects', { title: '기록 페이지' })).data;
  assert.equal((await c.post(`/api/projects/${project.id}/logs`, { title: '', content: [] })).status, 400, 'an empty log is refused');
  const content = [{ id: 'a', type: 'h2', text: '테스트' }, { id: 'b', type: 'video', text: 'https://youtu.be/WLRSEfk6EsY' }, { id: 'c', type: 'bookmark', text: 'https://a360.co/4ahu8QC' }];
  const log = (await c.post(`/api/projects/${project.id}/logs`, { log_date: '2026-02-14', title: '2차 주행테스트', content })).data;
  assert.deepEqual(log.content.map((/** @type {any} */ b) => b.type), ['h2', 'video', 'bookmark']);
  assert.equal(log.note, '');
  const old = (await c.post(`/api/projects/${project.id}/logs`, { note: '예전 방식 기록' })).data;
  assert.equal(old.note, '예전 방식 기록', 'plain-text logs still work');
  const edited = (await c.patch(`/api/projects/${project.id}/logs/${old.id}`, { note: '', content: [{ id: 'x', type: 'text', text: '블록으로 바꿈' }] })).data;
  assert.equal(edited.content[0].text, '블록으로 바꿈');

  await pool.query(`INSERT INTO passkeys(id,user_id,name,credential_id,public_key,counter,transports_json,created_at) VALUES(gen_random_uuid(),$1,'테스트','cred-log','AA',0,'[]',now())`, [userId]);
  const sid = decodeURIComponent(c.cookie.split('=')[1]).slice(2).split('.')[0];
  await pool.query(`UPDATE user_sessions SET sess=(sess::jsonb || jsonb_build_object('verifiedAt', $2::bigint))::json WHERE sid=$1`, [sid, Date.now()]);
  forgetSessions(sid);
  const refused = await c.patch(`/api/projects/${project.id}/logs/${log.id}`, { content: [{ id: 'a', type: 'text', text: '바꿈' }] });
  assert.equal(refused.data.code, 'PASSKEY_REQUIRED', 'a log body save asks for the passkey every time');
  assert.equal((await c.patch(`/api/projects/${project.id}/logs/${log.id}`, { title: '제목만' })).status, 200, 'title alone keeps the 10-minute window');

  // Lectures: a signed-in user can watch saved links without repeated passkey prompts.
  const lec = await c.post('/api/lectures', { items: [{ url: 'https://example.com/lecture-1', title: '물리1 1강', academy: '지대연', subject: '물리1', lecture_date: '2026-10-17' }] });
  assert.equal(lec.status, 201);
  assert.equal((await c.post('/api/lectures', { url: 'not a link' })).status, 400);
  const open = await c.get('/api/lectures');
  assert.equal(open.status, 200, 'opening lecture list does not request a passkey');
  assert.deepEqual(open.data.map((/** @type {any} */ l) => l.title), ['물리1 1강']);
  assert.equal((await c.get('/api/lectures')).status, 200, 'reopening lecture list remains readable without another prompt');
  await pool.query(`DELETE FROM passkeys WHERE credential_id='cred-log'`);
});

test('blocks can carry size, colour, highlight and a file shortcut', async () => {
  const c = new Client(base);
  await c.login();
  const project = (await c.post('/api/projects', { title: '서식' })).data;
  const fileId = '3f1c2b0e-9a4d-4b7e-8c55-0a1b2c3d4e5f';
  const content = [
    { id: 'a', type: 'text', text: '크고 빨간 글씨', size: 'xl', color: 'red' },
    { id: 'b', type: 'callout', text: '노란 하이라이트', bg: 'yellow' },
    { id: 'c', type: 'file', text: '보고서.pdf', fileId },
  ];
  assert.equal((await c.patch(`/api/projects/${project.id}`, { content })).status, 200);
  const saved = (await c.get(`/api/projects/${project.id}`)).data.project.content;
  assert.deepEqual([saved[0].size, saved[0].color, saved[1].bg, saved[2].fileId], ['xl', 'red', 'yellow', fileId]);
  assert.equal(saved[1].size, '', 'unset style fields default to empty');
  for (const bad of [{ size: 'huge' }, { color: 'neon' }, { bg: 'sparkle' }, { fileId: 'not-a-uuid' }]) {
    assert.equal((await c.patch(`/api/projects/${project.id}`, { content: [{ id: 'x', type: 'text', text: 'a', ...bad }] })).status, 400, JSON.stringify(bad));
  }
});

test('blocks can link a page, embed project cards and keep inline marks in the text', async () => {
  const c = new Client(base);
  await c.login();
  const a = (await c.post('/api/projects', { title: '본문' })).data;
  const b = (await c.post('/api/projects', { title: '링크 대상' })).data;
  const rich = `**굵게** {c:blue|파랑} {h:yellow|노랑} [[p:${b.id}|링크 대상]]`;
  const content = [
    { id: 'a', type: 'text', text: rich },
    { id: 'b', type: 'page', text: '링크 대상', pageId: b.id },
    { id: 'c', type: 'summary' }, { id: 'd', type: 'recent' }, { id: 'e', type: 'tasks' },
  ];
  assert.equal((await c.patch(`/api/projects/${a.id}`, { content })).status, 200);
  const saved = (await c.get(`/api/projects/${a.id}`)).data.project.content;
  assert.equal(saved[0].text, rich, 'inline marks are stored as typed');
  assert.deepEqual([saved[1].pageId, saved[2].type, saved[4].type], [b.id, 'summary', 'tasks']);
  assert.equal((await c.patch(`/api/projects/${a.id}`, { content: [{ id: 'x', type: 'page', text: 'a', pageId: 'nope' }] })).status, 400);
});

test('import: file data is added once, and calendar exams/performance move into the assessments tab', async () => {
  const c = new Client(base);
  await c.login();
  const body = {
    school_year: 2,
    assessments: [
      { kind: 'exam', title: '1학년 1학기 중간고사', subject: '수학', school_year: 1, semester: 1, status: 'submitted', score: 95 },
      { title: '수행1', subject: '국어', semester: 2, deadline: '2025-11-21', weight: 20 },
    ],
    projects: [{ title: '여행 준비물', icon: 'star', content: [{ id: 'a', type: 'todo', text: '여권' }], start_date: '2026-01-24', due_date: '2026-02-21', status: 'done' }],
    study_sessions: [{ date: '2026-10-17', start: '19:30', minutes: 150 }],
    gradebooks: [{ title: '수학', subject: '수학', school_year: 1, semester: 1, items: [{ name: '중간고사', weight: 50, score: 97 }, { name: '기말고사', weight: 50, score: null }] }],
  };
  const first = await c.post('/api/import', body);
  assert.deepEqual([first.data.assessments, first.data.projects, first.data.skipped], [2, 1, 0]);
  const book = (await c.get('/api/gradebooks')).data.find((/** @type {any} */ g) => g.title === '수학');
  assert.ok(book, 'gradebook imported');
  const full = (await c.get(`/api/gradebooks/${book.id}`)).data;
  assert.deepEqual(full.items.map((/** @type {any} */ i) => i.name), ['중간고사', '기말고사']);
  assert.equal(Number(full.scores.find((/** @type {any} */ x) => x.item_id === full.items[0].id).score), 97);
  // An official record replaces every earlier gradebook of the same subject and term (even duplicates).
  await c.post('/api/gradebooks', { title: '수 학', subject: '수학', school_year: 1, semester: 1 });
  const official = await c.post('/api/import', { gradebooks: [{ title: '수학', subject: '수학', school_year: 1, semester: 1, class_label: '나이스 B', replace: true, items: [{ name: '중간고사', weight: 30, score: 97 }, { name: '기말고사', weight: 30, score: 72 }, { name: '수행1', kind: 'performance', weight: 20, score: 100 }, { name: '수행2', kind: 'performance', weight: 20, score: 90 }] }] });
  assert.equal(official.data.gradebooks, 1);
  const books = (await c.get('/api/gradebooks')).data.filter((/** @type {any} */ g) => g.title === '수학');
  assert.equal(books.length, 1, 'replaced, not duplicated');
  assert.equal(books[0].item_count, 4);
  // A newer Notion export replaces the earlier imported page and brings its logs.
  await c.post('/api/import', { projects: [{ title: '노션 페이지', description: '노션에서 옮겨 옴' }] });
  const again2 = await c.post('/api/import', { projects: [{ title: '노션 페이지', description: '노션에서 옮겨 옴', replace: true, logs: [{ log_date: '2026-02-07', title: '1차 테스트', content: [{ id: 'l1', type: 'text', text: '설치' }] }] }] });
  assert.equal(again2.data.replaced_projects, 1);
  const np = (await c.get('/api/projects')).data.filter((/** @type {any} */ p) => p.title === '노션 페이지');
  assert.equal(np.length, 1);
  assert.equal((await c.get(`/api/projects/${np[0].id}`)).data.logs[0].title, '1차 테스트');
  // A swept calendar copy of the same exam is folded away.
  const tidyDay = addDays(todayKST(), 11);
  await c.post('/api/import', { assessments: [{ kind: 'exam', title: '중간고사', subject: '수학', deadline: tidyDay, school_year: 3 }, { kind: 'exam', title: '수학 중간고사', subject: '', description: '캘린더에서 옮겨 왔어요.', deadline: tidyDay, school_year: 3 }] });
  const tidy = await c.post('/api/import/tidy', { apply: true });
  assert.equal(tidy.data.removed.length, 1);
  // A gradebook item linked to an assessment keeps the score in step both ways.
  await c.post('/api/import', { gradebooks: [{ title: '국어', subject: '국어', school_year: 3, semester: 2, replace: true, items: [{ name: '중간시험', weight: 30, score: 75.5 }, { name: '설득력 있게 주장하기', kind: 'performance', weight: 70, assessment: { title: '국어 수행: 설득력 있게 주장하기' } }] }] });
  const linkedA = (await c.get('/api/assessments')).data.find((/** @type {any} */ a) => a.title === '국어 수행: 설득력 있게 주장하기');
  assert.ok(linkedA, 'the performance assessment was added to the tab');
  assert.equal((await c.get(`/api/assessments/${linkedA.id}`)).data.grades[0].item_name, '설득력 있게 주장하기');
  await c.patch(`/api/assessments/${linkedA.id}`, { score: 90 });
  const kb = (await c.get('/api/gradebooks')).data.find((/** @type {any} */ g) => g.title === '국어' && g.semester === 2);
  let kfull = (await c.get(`/api/gradebooks/${kb.id}`)).data;
  const pItem = kfull.items.find((/** @type {any} */ i) => i.assessment_id === linkedA.id);
  assert.equal(Number(kfull.scores.find((/** @type {any} */ x) => x.item_id === pItem.id).score), 90, 'assessment score → gradebook');
  await c.put(`/api/gradebooks/${kb.id}/scores`, { scores: [{ student_id: kfull.students[0].id, item_id: pItem.id, score: 85 }] });
  assert.equal(Number((await c.get(`/api/assessments/${linkedA.id}`)).data.assessment.score), 85, 'gradebook score → assessment');
  // A schedule entry that is really a 수행평가 moves to the tab and leaves the calendar (no duplicate).
  const dupDay = addDays(todayKST(), 3);
  await c.post('/api/weekly-schedule', { date: dupDay, title: '영어 말하기 수행', category: '학교' });
  await c.post('/api/import/from-calendar', { apply: true });
  const wk = (await c.get(`/api/schedule/week?from=${dupDay}&to=${dupDay}`)).data;
  const dayInfo = (wk.days ?? wk)[0];
  const all = [...dayInfo.allDay, ...dayInfo.blocks];
  assert.equal(all.filter((/** @type {any} */ b) => /영어 말하기 수행/.test(b.title)).length, 0, 'not kept twice');
  assert.ok((await c.get('/api/assessments')).data.some((/** @type {any} */ a) => a.title === '영어 말하기 수행'));
  const imported = (await c.get('/api/projects')).data.find((/** @type {any} */ p) => p.title === '여행 준비물');
  assert.equal(imported.status, 'done');
  assert.equal(String(imported.start_date).slice(0, 10), '2026-01-24');
  const again = await c.post('/api/import', body);
  assert.deepEqual([again.data.assessments, again.data.projects, again.data.skipped], [0, 0, 5], 'same file twice adds nothing');
  assert.equal((await c.post('/api/import', { assessments: [{ title: 'x', score: 500 }] })).status, 400);

  // The same exam from the Notion file and the calendar is kept once.
  const examDay = addDays(todayKST(), 9);
  await c.post('/api/import', { assessments: [{ kind: 'exam', title: '3학년 1학기 기말고사', subject: '국어', school_year: 3, semester: 1, deadline: examDay }] });
  await c.post('/api/tasks', { title: '국어 기말고사', due_date: examDay });
  const sweep = await c.post('/api/import/from-calendar', {});
  assert.ok(sweep.data.items.find((/** @type {any} */ i) => i.title === '국어 기말고사').exists, 'matched to the imported exam');
  await c.post('/api/import/from-calendar', { apply: true });
  assert.equal((await c.get('/api/assessments')).data.filter((/** @type {any} */ a) => a.deadline?.startsWith(examDay)).length, 1);
  const day = addDays(todayKST(), 5);
  const task = (await c.post('/api/tasks', { title: '영어 수행평가 발표', due_date: day })).data;
  await c.post('/api/tasks', { title: '장보기', due_date: day });
  const preview = await c.post('/api/import/from-calendar', {});
  assert.deepEqual(preview.data.items.map((/** @type {any} */ i) => [i.title, i.kind]), [['영어 수행평가 발표', 'performance']]);
  assert.equal(preview.data.created, 0, 'preview changes nothing');
  const done = await c.post('/api/import/from-calendar', { apply: true });
  assert.equal(done.data.created, 1);
  const list = (await c.get('/api/assessments')).data;
  assert.ok(list.some((/** @type {any} */ a) => a.title === '영어 수행평가 발표' && a.deadline.startsWith(day)));
  const linked = (await c.get('/api/tasks')).data.find((/** @type {any} */ t) => t.id === task.id);
  assert.ok(linked?.assessment_id, 'the task is linked to its assessment');
  assert.equal((await c.post('/api/import/from-calendar', { apply: true })).data.created, 0, 'running again adds nothing');
});

test('daily Kakao summary covers tomorrow: school calendar, lessons, schedule, tasks, sessions', async () => {
  const { dailySummary } = await import('../server/routes/kakao.js');
  const c = new Client(base);
  const userId = await c.login();
  const tomorrow = addDays(todayKST(), 1);
  await c.patch('/api/settings', { schoolGrade: '1', schoolClass: '1' });
  await c.put('/api/timetable', { weekday: new Date(`${tomorrow}T12:00:00Z`).getUTCDay(), period: 1, subject: '영어A', start_time: null, end_time: null, room: '', grade_level: null, class_name: '', color: '' });
  await c.post('/api/tasks', { title: '내일 제출 확인', due_date: tomorrow, start_time: '19:00' });
  const text = await dailySummary(userId);
  assert.match(text, /^내일\(/);
  assert.match(text, /시간표\n· 1교시 영어A/);
  assert.match(text, /할 일\n· 19:00 내일 제출 확인/);
  assert.doesNotMatch(text, /\(주제\)|undefined/);
});

test('all-day tasks show on their day and are never placed into free time', async () => {
  const c = new Client(base);
  await c.login();
  const day = addDays(mondayOf(addDays(todayKST(), 7)), 1);
  const r = await c.post('/api/tasks', { title: '체험학습', due_date: day, all_day: true, start_time: '10:00' });
  assert.equal(r.status, 201);
  assert.equal(r.data.all_day, true);
  assert.equal(r.data.start_time, null);
  const placed = await c.post('/api/tasks/auto-place', { from: day, to: day });
  assert.ok(!placed.data.placed.some((/** @type {any} */ p) => p.id === r.data.id));
  const week = await c.get(`/api/schedule/week?from=${day}&days=1`);
  const chip = week.data.days[0].allDay.find((/** @type {any} */ b) => b.id === r.data.id);
  assert.equal(chip.allDayTask, true);
});

test('recurring event can change from a date on: the old time ends the day before', async () => {
  const c = new Client(base);
  await c.login();
  const monday = addDays(mondayOf(addDays(todayKST(), 14)), 0);
  const nextMonday = addDays(monday, 7);
  const old = await c.post('/api/recurring-events', { title: '영어학원', weekday: 1, start_time: '17:00', end_time: '18:00', category: '학원' });
  const r = await c.post(`/api/recurring-events/${old.data.id}/change-from`, { date: nextMonday, start_time: '19:00', end_time: '20:00' });
  assert.equal(r.status, 201);
  assert.equal(r.data.valid_from, nextMonday);
  const at = async (/** @type {string} */ d) => (await c.get(`/api/schedule/week?from=${d}&days=1`)).data.days[0].blocks.filter((/** @type {any} */ b) => b.title === '영어학원').map((/** @type {any} */ b) => b.start);
  assert.deepEqual(await at(monday), [17 * 60]);
  assert.deepEqual(await at(nextMonday), [19 * 60]);
  await c.del(`/api/recurring-events/${old.data.id}`);
  await c.del(`/api/recurring-events/${r.data.id}`);
});

test('timetable overrides: an exam day becomes one block, and periods 5-7 can be a club', async () => {
  const c = new Client(base);
  await c.login();
  const monday = addDays(mondayOf(addDays(todayKST(), 21)), 0);
  for (const p of [1, 2, 5, 6, 7]) await c.put('/api/timetable', { weekday: 1, period: p, subject: `과목${p}`, start_time: null, end_time: null, room: '', grade_level: null, class_name: '', color: '' });
  const exam = await c.post('/api/timetable-overrides', { date: monday, periods: [], label: '기말고사' });
  assert.equal(exam.status, 201);
  let day = (await c.get(`/api/schedule/week?from=${monday}&days=1`)).data.days[0];
  assert.deepEqual(day.blocks.filter((/** @type {any} */ b) => b.kind === 'lesson').map((/** @type {any} */ b) => b.title), ['기말고사']);
  await c.del(`/api/timetable-overrides/${exam.data.id}`);
  const club = await c.post('/api/timetable-overrides', { date: monday, periods: [5, 6, 7], label: '동아리' });
  day = (await c.get(`/api/schedule/week?from=${monday}&days=1`)).data.days[0];
  assert.deepEqual(day.blocks.filter((/** @type {any} */ b) => b.kind === 'lesson').map((/** @type {any} */ b) => b.title), ['과목1', '과목2', '동아리']);
  await c.del(`/api/timetable-overrides/${club.data.id}`);
});

test('widget summary: token URL gives now/next/tasks as text and JSON, and rejects a wrong token', async () => {
  const c = new Client(base);
  await c.login();
  const feed = (await c.get('/api/calendar/feed')).data.url;
  const path = new URL(feed).pathname;
  const txt = await fetch(`${base}${path.replace(/\.ics$/, '.txt')}`);
  assert.equal(txt.status, 200);
  assert.match(await txt.text(), /^지금 /);
  const json = await (await fetch(`${base}${path.replace(/\.ics$/, '.json')}`)).json();
  assert.equal(typeof json.tasksLeft, 'number');
  assert.ok(json.lines.length >= 1 && json.lines.length <= 8);
  const html = await (await fetch(`${base}${path.replace(/\.ics$/, '.html')}`)).text();
  assert.match(html, /Apple SD Gothic Neo/);
  const png = Buffer.from(await (await fetch(`${base}${path.replace(/\.ics$/, '.png')}`)).arrayBuffer());
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  const live = await fetch(`${base}${path.replace(/\.ics$/, '.live')}`);
  assert.match(live.headers.get('content-security-policy') ?? '', /script-src 'unsafe-inline'/);
  assert.match(await live.text(), /setInterval\(tick,1000\)/);
  const woff = await fetch(`${base}/calendar/feed/Pretendard-Bold.woff2`);
  assert.equal(woff.status, 200);
  assert.equal(woff.headers.get('content-type'), 'font/woff2');
  assert.match(html, /color="#/);
  assert.equal((await fetch(`${base}/calendar/feed/${'x'.repeat(30)}.txt`)).status, 404);
});

test('QR login: a computer waits, a signed-in phone approves once, the computer gets a session', async () => {
  const pc = new Client(base);
  const start = await pc.post('/api/auth/qr/start', {});
  assert.equal(start.status, 200);
  assert.match(start.data.pin, /^\d{4}$/);
  assert.equal((await pc.post('/api/auth/qr/poll', { pollToken: start.data.pollToken })).data.status, 'pending');
  assert.equal((await pc.post('/api/auth/qr/poll', { pollToken: 'nope' })).data.status, 'expired');

  const phone = new Client(base);
  await phone.login();
  const info = await phone.get(`/api/auth/qr/info?c=${start.data.code}`);
  assert.equal(info.data.pin, start.data.pin);
  assert.equal((await phone.post('/api/auth/qr/approve', { code: 'wrong' })).status, 404);
  assert.equal((await phone.post('/api/auth/qr/approve', { code: start.data.code })).status, 200);

  assert.equal((await new Client(base).get(`/api/auth/qr/info?c=${start.data.code}`)).status, 401);
  const got = await pc.post('/api/auth/qr/poll', { pollToken: start.data.pollToken });
  assert.equal(got.data.status, 'approved');
  assert.ok(got.data.csrfToken);
  assert.equal((await pc.get('/api/tasks')).status, 200);
  assert.equal((await pc.post('/api/auth/qr/poll', { pollToken: start.data.pollToken })).data.status, 'expired');
});

test('QR step-up: a signed-in computer gets a fresh passkey check from the phone, only for its own account', async () => {
  const phone = new Client(base);
  await phone.login();
  const pc = new Client(base);
  await pc.login();
  assert.equal((await new Client(base).post('/api/auth/qr/start', { purpose: 'stepup' })).status, 401);
  const start = await pc.post('/api/auth/qr/start', { purpose: 'stepup' });
  assert.equal(start.status, 200);
  // phone and pc are different test users here: the phone cannot approve another account's request
  assert.equal((await phone.post('/api/auth/qr/approve', { code: start.data.code })).status, 403);
});

test('signed-in devices: list, and sign another one out', async () => {
  const a = new Client(base);
  const uid = await a.login();
  const b = new Client(base);
  await b.login(uid);
  const list = await a.get('/api/security/sessions');
  assert.equal(list.status, 200);
  assert.ok(list.data.some((s) => s.current));
  const other = list.data.find((s) => !s.current);
  if (other) {
    assert.equal((await a.del(`/api/security/sessions/${other.id}`)).status, 200);
    assert.equal((await b.get('/api/tasks')).status, 401);
  }
  assert.equal((await a.del('/api/security/sessions/nope')).status, 404);
});

test('kakao deadline + weekly summaries: quiet when nothing is due, useful when something is', async () => {
  const { deadlineSummary, weeklySummary } = await import('../server/routes/kakao.js');
  const c = new Client(base);
  const uid = await c.login();
  assert.equal(await deadlineSummary(uid), null);
  await c.post('/api/tasks', { title: '내일 낼 숙제', due_date: addDays(todayKST(), 1), duration_minutes: 30 });
  const text = await deadlineSummary(uid);
  assert.match(String(text), /내일 낼 숙제/);
  const weekly = await weeklySummary(uid);
  assert.match(weekly, /이번 주 정리/);
  assert.match(weekly, /공부 0분/);
});

test('auto-place keeps work off today by default, but today-due tasks still land today; the setting turns it off', async () => {
  const c = new Client(base);
  await c.login();
  const today = studyToday();
  const later = (await c.post('/api/tasks', { title: '나중에 할 일', due_date: addDays(today, 3), duration_minutes: 30 })).data;
  const now = (await c.post('/api/tasks', { title: '오늘 마감', due_date: today, duration_minutes: 30 })).data;
  await c.post('/api/tasks/auto-place', { from: today, to: addDays(today, 3) });
  const list = (await c.get('/api/tasks')).data;
  const a = list.find((t) => t.id === later.id);
  const b = list.find((t) => t.id === now.id);
  assert.ok(a.start_time, 'later task placed');
  assert.ok(a.due_date > today, 'not placed on today');
  assert.equal(b.due_date, today);
  await c.patch('/api/settings', { autoPlaceNextDay: false });
  const again = (await c.post('/api/tasks', { title: '다시', due_date: addDays(today, 3), duration_minutes: 30 })).data;
  await c.post('/api/tasks/auto-place', { from: today, to: addDays(today, 3), ids: [again.id] });
  const t = (await c.get('/api/tasks')).data.find((x) => x.id === again.id);
  assert.ok(t.start_time);
});

test('postpone: overdue and today tasks move to tomorrow, untimed again', async () => {
  const c = new Client(base);
  await c.login();
  const today = studyToday();
  const a = (await c.post('/api/tasks', { title: '밀린 일', due_date: addDays(today, -2), duration_minutes: 30 })).data;
  const b = (await c.post('/api/tasks', { title: '다음주 일', due_date: addDays(today, 5), duration_minutes: 30 })).data;
  const r = await c.post('/api/tasks/postpone', {});
  assert.equal(r.status, 200);
  const list = (await c.get('/api/tasks')).data;
  assert.equal(list.find((t) => t.id === a.id).due_date, addDays(today, 1));
  assert.equal(list.find((t) => t.id === b.id).due_date, addDays(today, 5));
  assert.equal((await c.post('/api/tasks/postpone', { to: today })).status, 400);
});

test('carry-over: undone tasks from past days move to today on their own, done ones stay', async () => {
  const { resetCarryOver } = await import('../server/lib/carryOver.js');
  const c = new Client(base);
  await c.login();
  const today = studyToday();
  const a = (await c.post('/api/tasks', { title: '어제 못 한 일', due_date: addDays(today, -1), start_time: '20:00', duration_minutes: 30 })).data;
  const b = (await c.post('/api/tasks', { title: '어제 한 일', due_date: addDays(today, -1), duration_minutes: 30, completed: true })).data;
  const old = (await c.post('/api/tasks', { title: '한 달 전 일', due_date: addDays(today, -30), duration_minutes: 30 })).data;
  resetCarryOver();
  const list = (await c.get('/api/tasks')).data;
  const A = list.find((t) => t.id === a.id);
  assert.equal(A.due_date, today);
  assert.equal(A.start_time, null);
  assert.equal(A.deadline, addDays(today, -1));
  assert.equal(list.find((t) => t.id === b.id).due_date, addDays(today, -1));
  assert.equal(list.find((t) => t.id === old.id).due_date, addDays(today, -30));
});

test('book answer sheet: a marked name that is another account name sends the graded 회차 there', async () => {
  const a = new Client(base); await a.login();
  const b = new Client(base); const bId = await b.login();
  await pool.query("UPDATE users SET display_name='김민수' WHERE id=$1", [bId]);
  const m = (await a.post('/api/materials', { title: '자이스토리 고1 국어', kind: 'book', subject: '국어' })).data;
  const keys = (await a.put(`/api/materials/${m.id}/answers`, { text: '13회: 12345\n배점: 2, 3점 5' })).data;
  const r = await a.post(`/api/materials/${m.id}/answers/${keys.items[0].id}/mark`, { answers: [1, 2, 3, 4, 1], seconds: 0, who: '김민수' });
  assert.equal(r.status, 201);
  assert.equal(r.data.sent_to, '김민수');
  assert.equal(r.data.score, 8);
  // nothing kept on the sender's side
  assert.equal((await a.get(`/api/materials/${m.id}/answers`)).data.items[0].tries, 0);
  const mine = (await b.get('/api/materials')).data.find((x) => x.title === '자이스토리 고1 국어');
  assert.ok(mine);
  const theirs = (await b.get(`/api/materials/${mine.id}/answers`)).data;
  assert.equal(theirs.items[0].label, '13회');
  assert.equal(theirs.items[0].last.score, 8);
  // a name that is nobody's account stays with the sender, under that name
  const r2 = await a.post(`/api/materials/${m.id}/answers/${keys.items[0].id}/mark`, { answers: [1, 2, 3, 4, 5], who: '없는사람' });
  assert.equal(r2.data.sent_to, undefined);
  assert.deepEqual((await a.get(`/api/materials/${m.id}/answers`)).data.people, ['없는사람']);
  // 기록 지우기: one person's records go, the key stays
  assert.equal((await a.del(`/api/materials/${m.id}/answers/marks?who=${encodeURIComponent('없는사람')}`)).data.removed, 1);
  const after = (await a.get(`/api/materials/${m.id}/answers`)).data;
  assert.deepEqual(after.people, []);
  assert.equal(after.items.length, 1);
});

test('book answer sheet: its QR code finds my book, or brings in the book it was printed from', async () => {
  const a = new Client(base); await a.login();
  const b = new Client(base); await b.login();
  const m = (await a.post('/api/materials', { title: '자이스토리 고1 국어', kind: 'book', subject: '국어' })).data;
  await a.put(`/api/materials/${m.id}/answers`, { text: '1회: 12345\n13회: 54321' });
  assert.equal((await a.get(`/api/materials/sheet/${m.code}`)).data.id, m.id);
  const got = (await b.get(`/api/materials/sheet/${m.code}`)).data;
  assert.equal(got.title, '자이스토리 고1 국어');
  assert.notEqual(got.id, m.id);
  assert.deepEqual((await b.get(`/api/materials/${got.id}/answers`)).data.items.map((i) => i.label), ['1회', '13회']);
  assert.equal((await b.get(`/api/materials/sheet/${m.code}`)).data.id, got.id);
  assert.equal((await b.get('/api/materials/sheet/ZZZZ-ZZZZ-ZZZZ')).status, 404);
  // the timetable site's scan tab (calendar token, no session) finds it too
  const token = (await pool.query('SELECT calendar_token FROM users WHERE id=(SELECT user_id FROM materials WHERE id=$1)', [m.id])).rows[0].calendar_token;
  const r = await fetch(`${base}/calendar/feed/${token}.scan`, { method: "POST", headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'sheet', code: m.code }) });
  assert.equal((await r.json()).id, m.id);
});

test('timetable share: a read-only link any week, friends added by link, turning it off ends it', async () => {
  const a = new Client(base); await a.login();
  const b = new Client(base); await b.login();
  assert.equal((await a.get('/api/timetable-share')).data.token, null);
  const { token } = (await a.post('/api/timetable-share', {})).data;
  assert.ok(token.length >= 24);
  assert.equal((await a.post('/api/timetable-share', {})).data.token, token);
  const pub = await fetch(`${base}/api/tt/${token}?w=1`);
  assert.equal(pub.status, 200);
  const wk = await pub.json();
  assert.ok(Array.isArray(wk.days) && wk.days.length === 5);
  assert.equal(wk.tasks, undefined);
  const f = (await b.post('/api/timetable-share/friends', { link: `https://infotype.pages.dev/t/${token}` }));
  assert.equal(f.status, 201);
  assert.equal((await b.get('/api/timetable-share')).data.friends.length, 1);
  assert.equal((await b.get(`/api/timetable-share/friends/${f.data.id}/week?w=-1`)).status, 200);
  assert.equal((await a.post('/api/timetable-share/friends', { link: token })).status, 400);
  await a.del('/api/timetable-share');
  assert.equal((await fetch(`${base}/api/tt/${token}`)).status, 404);
  assert.equal((await b.get('/api/timetable-share')).data.friends[0].live, false);
});

test('휴강: a cancelled 학원 class moves its homework on to the next class, without a second copy', async () => {
  const c = new Client(base); await c.login();
  const today = studyToday();
  const wdOf = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const D = addDays(today, 3), X = addDays(today, 1);
  const ev = (await c.post('/api/recurring-events', { title: '수학학원', category: '학원', weekday: wdOf(D), start_time: '18:00', end_time: '20:00' })).data;
  const r = (await c.post('/api/tasks/routines', { title: '수학 숙제', weekdays: [wdOf(X)], duration_minutes: 30 })).data;
  assert.equal((await c.put(`/api/materials/academy-links/${ev.id}`, { routine_id: r.id })).status, 200);
  const all0 = (await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`)).data;
  const before = all0.filter((t) => t.routine_id === r.id);
  assert.deepEqual(before.map((t) => t.due_date), [X, addDays(X, 7)]);
  assert.equal((await c.post('/api/weekly-schedule', { date: D, title: '휴강', category: '휴강', start_time: '18:00', end_time: '20:00' })).status, 201);
  const after = (await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`)).data.filter((t) => t.routine_id === r.id);
  assert.deepEqual(after.map((t) => t.due_date), [addDays(X, 7)]);
  assert.equal(after[0].id, before[0].id);
  // running again changes nothing
  const again = (await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`)).data.filter((t) => t.routine_id === r.id);
  assert.deepEqual(again.map((t) => t.due_date), [addDays(X, 7)]);
  // taking the 휴강 back puts the homework back on its day
  const entries = (await c.get(`/api/weekly-schedule?from=${D}&to=${D}`)).data;
  await c.del(`/api/weekly-schedule/${entries.find((e) => e.category === '휴강').id}`);
  const back = (await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`)).data.filter((t) => t.routine_id === r.id);
  assert.deepEqual(back.map((t) => t.due_date), [X, addDays(X, 3)]);
  assert.equal(back[0].id, before[0].id);
});

test('휴강 entered earlier: homework already carried on to today still moves to the next class', async () => {
  const c = new Client(base); const uid = await c.login();
  const today = studyToday();
  const wdOf = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const D = addDays(today, -2), X = addDays(today, -4);
  const ev = (await c.post('/api/recurring-events', { title: '영어학원', category: '학원', weekday: wdOf(D), start_time: '18:00', end_time: '20:00' })).data;
  const r = (await c.post('/api/tasks/routines', { title: '영어 숙제', weekdays: [wdOf(X)], duration_minutes: 30 })).data;
  await c.put(`/api/materials/academy-links/${ev.id}`, { routine_id: r.id });
  // the homework of that past day, left undone and carried to today
  await pool.query(`INSERT INTO tasks(id,user_id,title,description,due_date,deadline,duration_minutes,category,priority,subtasks,routine_id,material_ids,created_at,updated_at)
    VALUES(gen_random_uuid(),$1,'영어 숙제','',$2,$3,30,'숙제','normal','[]',$4,'{}',now(),now())`, [uid, today, X, r.id]);
  await pool.query(`INSERT INTO weekly_schedule_entries(id,user_id,date,title,category,start_time,end_time,location,created_at,updated_at) VALUES(gen_random_uuid(),$1,$2,'휴강','휴강','18:00','20:00','',now(),now())`, [uid, D]);
  const list = (await c.get(`/api/tasks?from=${addDays(today, -7)}&to=${addDays(today, 13)}`)).data.filter((t) => t.routine_id === r.id && t.deadline === addDays(X, 7));
  assert.equal(list.length, 1);
  assert.equal(list[0].due_date, addDays(X, 7) < today ? today : addDays(X, 7));
});

test('class moved to another day (보강): its homework moves to that day', async () => {
  const c = new Client(base); await c.login();
  const today = studyToday();
  const wdOf = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const D = addDays(today, 3), X = addDays(today, 1), M = addDays(today, 5);
  const ev = (await c.post('/api/recurring-events', { title: '틀잡', category: '학원', weekday: wdOf(D), start_time: '18:00', end_time: '20:00' })).data;
  const r = (await c.post('/api/tasks/routines', { title: '틀잡 숙제', weekdays: [wdOf(X)], duration_minutes: 30 })).data;
  await c.put(`/api/materials/academy-links/${ev.id}`, { routine_id: r.id });
  await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`);
  await c.post('/api/weekly-schedule', { date: D, title: '틀잡', category: '휴강', start_time: '18:00', end_time: '20:00' });
  // a refresh in between (another device) already moved it to next week
  await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`);
  await c.post('/api/weekly-schedule', { date: M, title: '틀잡 보강', category: '학원', start_time: '18:00', end_time: '20:00' });
  const list = (await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`)).data.filter((t) => t.routine_id === r.id);
  assert.deepEqual(list.map((t) => [t.due_date, t.deadline]), [[addDays(X, 2), addDays(X, 2)], [addDays(X, 3), addDays(X, 7)]]);
});

test('class moved: a book homework with pages moves, and the bare book slot does not stay behind', async () => {
  const c = new Client(base); const uid = await c.login();
  const today = studyToday();
  const wdOf = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  const D = addDays(today, 2), X = addDays(today, 2), M = addDays(today, 3);
  const book = (await c.post('/api/materials', { title: '기출픽 통합사회', kind: 'book', subject: '사회' })).data;
  const ev = (await c.post('/api/recurring-events', { title: '이샘 통합사회', category: '학원', weekday: wdOf(D), start_time: '18:00', end_time: '20:00' })).data;
  const r = (await c.post('/api/tasks/routines', { title: '이샘 통합사회 숙제', weekdays: [wdOf(X)], duration_minutes: 45, material_ids: [book.id] })).data;
  await c.put(`/api/materials/academy-links/${ev.id}`, { routine_id: r.id });
  await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`);
  // the homework written with its pages, next to the bare slot
  await pool.query(`INSERT INTO tasks(id,user_id,title,description,due_date,deadline,duration_minutes,category,priority,subtasks,routine_id,material_id,material_ids,material_page_from,material_page_to,created_at,updated_at)
    VALUES(gen_random_uuid(),$1,'이샘 통합사회 숙제 · 기출픽 통합사회 20–31쪽','',$2,$2,45,'숙제','normal','[]',$3,$4,ARRAY[$4::uuid],20,31,now(),now())`, [uid, X, r.id, book.id]);
  await c.post('/api/weekly-schedule', { date: D, title: '이샘 통합사회', category: '휴강', start_time: '18:00', end_time: '20:00' });
  await c.post('/api/weekly-schedule', { date: M, title: '이샘 통합사회 보강', category: '학원', start_time: '18:00', end_time: '20:00' });
  // Task list GET is read-only; run the same recurrence and material-link sync used by the background worker.
  await (await import('../server/lib/routines.js')).ensureRoutineTasks(uid);
  await (await import('../server/routes/materials.js')).linkExistingTasks(uid);
  const list = (await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`)).data.filter((t) => t.routine_id === r.id && t.due_date <= M);
  assert.deepEqual(list.map((t) => [t.due_date, t.material_page_to]), [[M, 31]]);
  // left behind by the earlier version: a bare slot on the old day is cleared on the next look
  await pool.query(`INSERT INTO tasks(id,user_id,title,description,due_date,deadline,duration_minutes,category,priority,subtasks,routine_id,material_id,material_ids,created_at,updated_at)
    VALUES(gen_random_uuid(),$1,'이샘 통합사회 숙제 · 기출픽 통합사회','',$2,$2,45,'숙제','normal','[]',$3,$4,ARRAY[$4::uuid],now(),now())`, [uid, X, r.id, book.id]);
  await (await import('../server/lib/routines.js')).ensureRoutineTasks(uid);
  await (await import('../server/routes/materials.js')).linkExistingTasks(uid);
  const again = (await c.get(`/api/tasks?from=${today}&to=${addDays(today, 13)}`)).data.filter((t) => t.routine_id === r.id && t.due_date <= M);
  assert.deepEqual(again.map((t) => [t.due_date, t.material_page_to]), [[M, 31]]);
});

test('준비물의 다음 날짜는 주말을 건너뛰지 않고 달력상 바로 다음 날이다', async () => {
  const { nextSchoolDay } = await import('../server/routes/daily.js');
  assert.equal(nextSchoolDay('2026-11-06'), '2026-11-07'); // Friday → Saturday
  assert.equal(nextSchoolDay('2026-11-07'), '2026-11-08'); // Saturday → Sunday
  assert.equal(nextSchoolDay('2026-11-08'), '2026-11-09'); // Sunday → Monday
  assert.equal(nextSchoolDay('2026-11-09'), '2026-11-10'); // Monday → Tuesday
});

test('supplies: by subject for the next school day, by date, packing, and habits with streaks', async () => {
  const c = new Client(base);
  await c.login();
  const { nextSchoolDay } = await import('../server/routes/daily.js');
  const day = nextSchoolDay(studyToday());
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
  await c.put('/api/timetable', { weekday: wd, period: 1, subject: '체육' });
  assert.equal((await c.post('/api/supplies', { title: '체육복' })).status, 400);
  await c.post('/api/supplies', { title: '체육복', subject: '체육' });
  await c.post('/api/supplies', { title: '미술 재료', date: day });
  await c.post('/api/supplies', { title: '수학 교과서', subject: '수학' });
  const r = (await c.get('/api/supplies')).data;
  assert.equal(r.day, day);
  assert.deepEqual(r.next.map((x) => x.title).sort(), ['미술 재료', '체육복']);
  assert.equal((await c.post(`/api/supplies/${r.next[0].id}/pack`, { day, packed: true })).status, 200);
  assert.equal((await c.get('/api/supplies')).data.next.filter((x) => x.packed).length, 1);

  const h = (await c.post('/api/habits', { title: '영단어 10개' })).data;
  assert.equal((await c.post(`/api/habits/${h.id}/toggle`, { done: true })).status, 200);
  const list = (await c.get('/api/habits')).data;
  assert.equal(list.habits[0].doneToday, true);
  assert.equal(list.habits[0].streak, 1);
  assert.equal(list.habits[0].week[6], true);
  await c.post(`/api/habits/${h.id}/toggle`, { done: false });
  assert.equal((await c.get('/api/habits')).data.habits[0].streak, 0);
});

test('supplies: several 자료 in one 준비물 are packed by scanning each label, moving them to 가방', async () => {
  const c = new Client(base);
  await c.login();
  const { nextSchoolDay } = await import('../server/routes/daily.js');
  const day = nextSchoolDay(studyToday());
  const a = (await c.post('/api/materials', { kind: 'print', title: '함수 학습지', subject: '수학' })).data;
  const b = (await c.post('/api/materials', { kind: 'print', title: '서술형 연습지', subject: '수학' })).data;
  const made = await c.post('/api/supplies', { date: day, links: ['m:' + a.id, 'm:' + b.id] });
  assert.equal(made.status, 201);
  assert.equal(made.data.title, '함수 학습지 외 1개');
  let next = (await c.get('/api/supplies')).data.next.find((x) => x.id === made.data.id);
  assert.equal(next.items.length, 2);
  assert.equal(next.packed, false);
  assert.equal((await c.post(`/api/supplies/${made.data.id}/pack`, { day, packed: true })).status, 400);
  const first = await c.post(`/api/supplies/${made.data.id}/pack-scan`, { day, code: a.code });
  assert.equal(first.status, 200);
  assert.deepEqual([first.data.done, first.data.total, first.data.complete], [1, 2, false]);
  assert.equal((await c.post(`/api/supplies/${made.data.id}/pack-scan`, { day, code: a.code })).status, 400);
  const second = await c.post(`/api/supplies/${made.data.id}/pack-scan`, { day, code: `https://x.test/s/t?c=${b.code}` });
  assert.equal(second.data.complete, true);
  next = (await c.get('/api/supplies')).data.next.find((x) => x.id === made.data.id);
  assert.equal(next.packed, true);
  const mats = (await c.get('/api/materials')).data;
  assert.deepEqual(mats.filter((m) => [a.id, b.id].includes(m.id)).map((m) => m.location), ['가방', '가방']);
  await c.post(`/api/supplies/${made.data.id}/pack`, { day, packed: false });
  next = (await c.get('/api/supplies')).data.next.find((x) => x.id === made.data.id);
  assert.equal(next.items.filter((x) => x.packed).length, 0);
});

test('day-adjust: dinner and the trip home can be moved on one day and put back', async () => {
  const c = new Client(base);
  await c.login();
  const day = addDays(todayKST(), 2);
  const weekOf = async () => (await c.get(`/api/schedule/week?from=${day}&days=1`)).data.days[0].blocks;
  const before = (await weekOf()).find((b) => b.kind === 'meal' && b.id.startsWith('dinner'));
  assert.ok(before, 'dinner is planned');
  assert.equal((await c.put('/api/day-adjust', { date: day, key: 'dinner', start: 19 * 60 })).status, 200);
  const moved = (await weekOf()).find((b) => b.id === `dinner-${day}`);
  assert.equal(moved.start, 19 * 60);
  assert.equal(moved.adjusted, true);
  await c.put('/api/day-adjust', { date: day, key: 'dinner', start: null });
  assert.equal((await weekOf()).find((b) => b.id === `dinner-${day}`).start, before.start);
  assert.equal((await c.put('/api/day-adjust', { date: day, key: 'nope', start: 10 })).status, 400);
});

test('day-adjust: the school lunch break moves too, keeping its length', async () => {
  const c = new Client(base);
  await c.login();
  const monday = addDays(mondayOf(todayKST()), 7);
  await c.put('/api/timetable', { weekday: 1, period: 5, subject: '사회' });
  const lunchOf = async () => (await c.get(`/api/schedule/week?from=${monday}&days=1`)).data.days[0].blocks.find((b) => b.kind === 'lunch');
  const before = await lunchOf();
  assert.ok(before);
  await c.put('/api/day-adjust', { date: monday, key: 'lunch', start: before.start + 20 });
  const after = await lunchOf();
  assert.equal(after.start, before.start + 20);
  assert.equal(after.end - after.start, before.end - before.start);
});

test('calendar feed: classes, lunch, dinner, plans and tasks are all there, each once', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const { feedEvents } = await import('../server/routes/calendar.js');
  const monday = addDays(mondayOf(todayKST()), 7);
  await c.put('/api/timetable', { weekday: 1, period: 1, subject: '국어' });
  await c.put('/api/timetable', { weekday: 1, period: 5, subject: '사회' });
  await c.post('/api/weekly-schedule', { date: monday, title: '치과', category: '집', start_time: '17:00', end_time: '17:40' });
  await c.post('/api/tasks', { title: '영단어', due_date: monday, start_time: '20:00', duration_minutes: 30 });
  const events = await feedEvents(uid);
  const on = events.filter((e) => e.date === monday).map((e) => e.title);
  for (const t of ['1교시 국어', '5교시 사회', '점심시간', '저녁', '치과', '영단어']) assert.ok(on.includes(t), `${t} in feed: ${on.join(', ')}`);
  const keys = events.map((e) => `${e.date}|${e.time}|${e.title}`);
  assert.equal(new Set(keys).size, keys.length, 'no repeats');
  assert.equal(new Set(events.map((e) => e.uid)).size, events.length, 'unique UIDs');
  const user = await pool.query('SELECT calendar_token FROM users WHERE id=$1', [uid]);
  const ics = await (await fetch(`${base}/calendar/feed/${user.rows[0].calendar_token}.ics`)).text();
  assert.match(ics, /SUMMARY:1교시 국어/);
  assert.match(ics, /REFRESH-INTERVAL/);
});

test('calendar feeds split into 학교 / 학원 / 집·그외, and the quick timetable page renders', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const monday = addDays(mondayOf(todayKST()), 7);
  await c.put('/api/timetable', { weekday: 1, period: 1, subject: '국어' });
  await c.post('/api/weekly-schedule', { date: monday, title: '수학학원', category: '학원', start_time: '18:00', end_time: '20:00' });
  await c.post('/api/weekly-schedule', { date: monday, title: '치과', category: '집', start_time: '16:30', end_time: '17:00' });
  const token = (await pool.query('SELECT calendar_token FROM users WHERE id=$1', [uid])).rows[0].calendar_token;
  const get = async (suffix) => (await fetch(`${base}/calendar/feed/${token}${suffix}`)).text();
  const school = await get('.school.ics');
  const academy = await get('.academy.ics');
  const home = await get('.home.ics');
  assert.match(school, /X-WR-CALNAME:INFOtype 학교/);
  assert.match(school, /SUMMARY:1교시 국어/);
  assert.doesNotMatch(school, /수학학원|치과/);
  assert.match(academy, /SUMMARY:수학학원/);
  assert.doesNotMatch(academy, /국어|치과/);
  assert.match(home, /SUMMARY:치과/);
  assert.doesNotMatch(home, /1교시|수학학원/);
  const week = await fetch(`${base}/calendar/feed/${token}.week`);
  assert.equal(week.status, 200);
  const html = await week.text();
  assert.match(html, /시간표<\/h2>|시간표/);
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.equal((await fetch(`${base}/calendar/feed/${'x'.repeat(30)}.week`)).status, 404);
});

test('반복 숙제: no weekday input derives homework date from the linked academy class', async () => {
  const c = new Client(base); await c.login();
  const today = todayKST();
  const academyDate = addDays(today, 3);
  const weekday = new Date(academyDate + 'T12:00:00Z').getUTCDay();
  const ev = (await c.post('/api/recurring-events', { title: '영어학원', category: '학원', weekday, start_time: '18:00', end_time: '20:00' })).data;
  const classDate = Array.from({ length: 8 }, (_, i) => addDays(today, i)).find((d) => new Date(d + 'T12:00:00Z').getUTCDay() === ev.weekday);
  assert.equal(ev.weekday, weekday, JSON.stringify({ today, academyDate, weekday, ev }));
  const routine = (await c.post('/api/tasks/routines', { title: '영어 숙제', weekdays: [], duration_minutes: 30 })).data;
  assert.equal(routine.made, 0);
  assert.equal((await c.put('/api/materials/academy-links/' + ev.id, { routine_id: routine.id })).status, 200);
  const tasks = (await c.get('/api/tasks?from=' + today + '&to=' + addDays(today, 13))).data.filter((t) => t.routine_id === routine.id);
  assert.deepEqual(tasks.map((t) => String(t.deadline).slice(0, 10)), [addDays(classDate, -1), addDays(classDate, 6)], JSON.stringify({ today, academyDate, weekday, evWeekday: ev.weekday, classDate, tasks }));
});
test('반복 숙제: weekdays are optional for academy-linked routines and legacy weekdays still work', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const wd = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
  const days = [2, 3, 4].map((i) => addDays(today, i));
  const empty = await c.post('/api/tasks/routines', { title: '연결 전 영어 숙제' });
  assert.equal(empty.status, 201);
  assert.equal(empty.data.made, 0);
  await c.del('/api/tasks/routines/' + empty.data.id);
  const r = await c.post('/api/tasks/routines', { title: '영어 숙제', weekdays: days.map(wd), duration_minutes: 30 });
  assert.equal(r.status, 201);
  assert.ok(r.data.made >= 3);
  const tasks = (await c.get('/api/tasks')).data.filter((t) => t.title === '영어 숙제');
  for (const d of days) {
    const t = tasks.find((x) => x.due_date === d);
    assert.ok(t, `made for ${d}`);
    assert.ok(t.start_time, `placed a time on ${d}`);
  }
  // Calling again makes nothing new; deleting one does not bring it back.
  const before = (await c.get('/api/tasks')).data.filter((t) => t.title === '영어 숙제').length;
  await c.del(`/api/tasks/${tasks[0].id}`);
  assert.equal((await c.get('/api/tasks')).data.filter((t) => t.title === '영어 숙제').length, before - 1);
  assert.equal((await c.get('/api/tasks/routines')).data.length, 1);
  await c.del(`/api/tasks/routines/${r.data.id}`);
  assert.equal((await c.get('/api/tasks')).data.filter((t) => t.title === '영어 숙제' && t.due_date >= today && !t.completed).length, 0);
});

test('자료함: all new codes are prefix-free random IDs, found again by code or ISBN, and edited', async () => {
  const c = new Client(base);
  await c.login();
  const p1 = (await c.post('/api/materials', { kind: 'print', title: '수학 단원평가 1', subject: '수학', location: '파란 파일' })).data;
  const p2 = (await c.post('/api/materials', { kind: 'print', title: '영어 본문 정리' })).data;
  await c.patch(`/api/materials/${p1.id}`, { alt_codes: ['B P-0007'] });
  const b1 = (await c.post('/api/materials', { kind: 'book', title: '쎈 수학 3-2', isbn: '978-89-6747-1234', pages_total: 300 })).data;
  const m1 = (await c.post('/api/materials', { kind: 'other', title: '기타 자료집' })).data;
  const randomCode = /^[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){2}$/;
  assert.match(p1.code, randomCode, 'worksheets get a prefix-free random code');
  assert.match(p2.code, randomCode, 'worksheets get a prefix-free random code');
  assert.notEqual(p1.code, p2.code, 'each worksheet gets a different code');
  assert.match(b1.code, randomCode, 'books use the same random format');
  assert.match(m1.code, randomCode, 'other materials use the same random format');
  assert.equal(b1.isbn, '978896747 1234'.replace(' ', ''));
  assert.equal((await c.get(`/api/materials/lookup/${p2.code.toLowerCase()}`)).data.title, '영어 본문 정리');
  assert.equal((await c.get('/api/materials/lookup/BP0007')).data.id, p1.id, 'publisher labels match despite case, spaces, or hyphens');
  assert.equal((await c.get('/api/materials/lookup/9788967471234')).data.code, b1.code);
  assert.equal((await c.get('/api/materials/lookup/X-9999')).status, 404);
  const done = (await c.patch(`/api/materials/${p1.id}`, { status: 'done', pages_done: 2 })).data;
  assert.equal(done.status, 'done');
  assert.equal(done.location, '파란 파일');
  assert.equal((await c.get('/api/materials')).data.length, 4);
  assert.equal((await c.get('/api/materials/isbn/123')).status, 400);
  const other = new Client(base);
  await other.login();
  assert.equal((await other.get(`/api/materials/lookup/${p1.code}`)).status, 404);
});

test('자료함 sittings: scan → start from the last page → finish with the page reached; counts as study time', async () => {
  const c = new Client(base);
  await c.login();
  const book = (await c.post('/api/materials', { kind: 'book', title: '쎈 수학', subject: '수학', pages_total: 200, pages_done: 40 })).data;
  const start = await c.post(`/api/materials/${book.id}/start`, {});
  assert.equal(start.status, 201);
  assert.equal(start.data.page_from, 40);
  assert.equal(start.data.material.status, 'doing');
  assert.equal((await c.get('/api/materials/active')).data.material_id, book.id);
  await pool.query(`UPDATE material_sessions SET started_at=now()-interval '25 minutes' WHERE id=$1`, [start.data.id]);
  const fin = (await c.post(`/api/materials/sessions/${start.data.id}/finish`, { page_to: 58 })).data;
  assert.equal(fin.page_to, 58);
  assert.ok(fin.minutes >= 24);
  assert.equal((await c.get('/api/materials/lookup/' + book.code)).data.pages_done, 58);
  assert.equal((await c.get('/api/materials/active')).data, null);
  assert.equal((await c.get(`/api/materials/${book.id}/history`)).data[0].page_from, 40);
  const study = await pool.query(`SELECT minutes FROM study_sessions s JOIN users u ON u.id=s.user_id WHERE s.subject='수학' ORDER BY s.created_at DESC LIMIT 1`);
  assert.ok(study.rows[0].minutes >= 24);
  const print = (await c.post('/api/materials', { kind: 'print', title: '단원평가' })).data;
  const s2 = (await c.post(`/api/materials/${print.id}/start`, {})).data;
  assert.equal((await c.post(`/api/materials/sessions/${s2.id}/finish`, { done: true })).data.done, true);
  assert.equal((await c.get('/api/materials/lookup/' + print.code)).data.status, 'done');
});

test('ISBN lookup asks 국립중앙도서관 first when its key is set', async () => {
  const c = new Client(base);
  await c.login();
  const realFetch = globalThis.fetch;
  process.env.NL_API_KEY = 'test-key';
  /** @type {string[]} */
  const asked = [];
  globalThis.fetch = /** @type {any} */ (async (/** @type {any} */ url, /** @type {any} */ init) => {
    const u = String(url);
    if (u.includes('nl.go.kr')) {
      asked.push(u);
      return new Response(JSON.stringify({ TOTAL_COUNT: '1', docs: [{ TITLE: '쎈 중등 수학 3-2', AUTHOR: '좋은책신사고 편집부', PUBLISHER: '좋은책신사고', PAGE: '312 p.', TITLE_URL: 'http://seoji.nl.go.kr/cover.jpg' }] }), { headers: { 'content-type': 'application/json' } });
    }
    return realFetch(url, init);
  });
  try {
    const r = await c.get('/api/materials/isbn/9791125123456');
    assert.equal(r.status, 200);
    assert.equal(r.data.title, '쎈 중등 수학 3-2');
    assert.equal(r.data.pages_total, 312);
    assert.equal(r.data.cover_url, 'https://seoji.nl.go.kr/cover.jpg');
    assert.equal(r.data.source, '국립중앙도서관');
    assert.match(asked[0], /cert_key=test-key/);
    assert.match(asked[0], /isbn=9791125123456/);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.NL_API_KEY;
  }
});

test('quick scan by link: no sign-in, only that student 자료함, only scan actions', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const book = (await c.post('/api/materials', { kind: 'book', title: '개념원리', pages_total: 100, pages_done: 10 })).data;
  const token = (await pool.query('SELECT calendar_token FROM users WHERE id=$1', [uid])).rows[0].calendar_token;
  const call = (body) => fetch(`${base}/calendar/feed/${token}.scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, data: await r.json() }));
  assert.equal((await call({ action: 'lookup', code: book.code })).data.title, '개념원리');
  const animation = await call({
    action: 'animation', event_key: '123e4567-e89b-12d3-a456-426614174000',
    title: '개념원리', kind: 'start',
  });
  assert.equal(animation.status, 201);
  const feed = await call({ action: 'animations' });
  assert.ok(feed.data.events.some((event) => event.title === '개념원리' && event.kind === 'start'));
  assert.deepEqual((await call({ action: 'animations', after: feed.data.cursor })).data.events, []);
  const s = await call({ action: 'start', id: book.id });
  assert.equal(s.status, 201);
  assert.equal((await call({ action: 'active' })).data.material_id, book.id);
  assert.equal((await call({ action: 'finish', sid: s.data.id, page_to: 22 })).data.page_to, 22);
  assert.equal((await call({ action: 'lookup', code: book.code })).data.pages_done, 22);
  assert.equal((await call({ action: 'delete', id: book.id })).status, 400);
  const wrong = await fetch(`${base}/calendar/feed/${'x'.repeat(30)}.scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"action":"active"}' });
  assert.equal(wrong.status, 404);
});

test('보관 위치 list is saved in settings', async () => {
  const c = new Client(base);
  await c.login();
  assert.equal((await c.patch('/api/settings', { materialLocations: ['파란 파일', '책장 2칸'] })).status, 200);
  assert.deepEqual((await c.get('/api/me')).data.settings.materialLocations, ['파란 파일', '책장 2칸']);
});

test('printout without a label: found by a QR already on it, by the text on its first page, or from the open list', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const page = '3단원 물질의 구성 형성평가 1. 원자와 분자의 차이를 설명하시오. 2. 다음 중 홑원소 물질을 고르시오.';
  const p = (await c.post('/api/materials', { kind: 'print', title: '과학 학습지', alt_codes: ['https://pub.example/qr/123'], page_text: page })).data;
  await c.post('/api/materials', { kind: 'print', title: '국어 문학 갈래 복습', page_text: '국어 문학 갈래 복습 학습지 1. 다음 시의 화자의 정서를 쓰시오.' });
  assert.equal((await c.get(`/api/materials/lookup/${encodeURIComponent('https://pub.example/qr/123')}`)).data.id, p.id);
  // A blurry second reading of the same page (as OCR returns it) still finds it, and only it.
  const m = (await c.post('/api/materials/match', { text: '3단원 몰질의 구성 형성평가 1 원자와 분자의 차이를 설명하시오 2 다음 중 옴원소 물질을 고료시오' })).data;
  assert.equal(m[0].id, p.id);
  assert.equal(m.length, 1);
  // The name printed on a page finds an item that has no saved page.
  assert.equal((await c.post('/api/materials/match', { text: '국어 문학 갈래 복습 학습지 2번 밑줄 친 부분' })).data[0].title, '국어 문학 갈래 복습');
  assert.equal((await c.post('/api/materials/match', { text: 'ab' })).status, 400);
  assert.ok((await c.get('/api/materials/open')).data.some((x) => x.id === p.id));
  const token = (await pool.query('SELECT calendar_token FROM users WHERE id=$1', [uid])).rows[0].calendar_token;
  const r = await fetch(`${base}/calendar/feed/${token}.scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'match', text: page }) });
  assert.equal((await r.json())[0].id, p.id);
});

test('books by 회차, and a cover photo taken in the app', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const b = (await c.post('/api/materials', { kind: 'book', title: '수능 모의고사', progress_unit: 'round', pages_total: 10 })).data;
  assert.equal(b.progress_unit, 'round');
  const s = (await c.post(`/api/materials/${b.id}/start`, {})).data;
  await c.post(`/api/materials/sessions/${s.id}/finish`, { page_to: 3 });
  assert.equal((await c.get(`/api/materials/lookup/${b.code}`)).data.pages_done, 3);
  // A tiny real JPEG (SOI marker + padding) as the cover.
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(800, 1), Buffer.from([0xff, 0xd9])]);
  const put = await c.put(`/api/materials/${b.id}/cover`, { data: `data:image/jpeg;base64,${jpeg.toString('base64')}` });
  assert.equal(put.status, 200);
  assert.match(put.data.cover_url, /^\/api\/materials\/.+\/cover\?v=\d+$/);
  assert.equal((await c.put(`/api/materials/${b.id}/cover`, { data: 'data:image/png;base64,AAAA' })).status, 400);
  // Saving the book again keeps the photo address.
  const again = await c.patch(`/api/materials/${b.id}`, { note: '메모' });
  assert.equal(again.data.cover_url, put.data.cover_url);
  const got = await c.get(put.data.cover_url);
  assert.equal(got.status, 200);
  // On the quick-scan link page the photo comes through the link, not the signed-in API.
  const token = (await pool.query('SELECT calendar_token FROM users WHERE id=$1', [uid])).rows[0].calendar_token;
  const found = await (await fetch(`${base}/calendar/feed/${token}.scan`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'lookup', code: b.code }) })).json();
  assert.match(found.cover_url, new RegExp(`^/calendar/feed/${token}\\.cover-${b.id}\\?v=\\d+$`));
  const pic = await fetch(`${base}${found.cover_url}`);
  assert.equal(pic.status, 200);
  assert.equal(pic.headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(`${base}/calendar/feed/${'y'.repeat(30)}.cover-${b.id}`)).status, 404);
});

test('calendar groups: a 학원 class saved as 수업 or 보강 goes to the 학원 calendar', async () => {
  const { groupOf } = await import('../server/routes/calendar.js');
  assert.equal(groupOf({ kind: 'recurring', category: '수업', title: '손샘 내신' }), 'academy');
  assert.equal(groupOf({ kind: 'change', category: '보강', title: 'ET 특강' }), 'academy');
  assert.equal(groupOf({ kind: 'recurring', category: '학교', title: '손샘 내신' }), 'school');
  assert.equal(groupOf({ kind: 'lesson', title: '수학' }), 'school');
  assert.equal(groupOf({ kind: 'recurring', category: '수업', title: '방과후 수학' }), 'school');
  assert.equal(groupOf({ kind: 'recurring', category: '집', title: '저녁' }), 'home');
});

test('자료함 plan: target date spreads what is left, 단원, 회독, notes and pace', async () => {
  const { planOf } = await import('../server/routes/materials.js');
  // 100쪽 중 40쪽, 오늘 10쪽 함, 5일 남음 → 오늘 몫은 아침 기준 (100-30)/5 = 14쪽, 4쪽 남음.
  const p = planOf({ pages_total: 100, pages_done: 40, target_date: '2026-11-05' }, { doneToday: 10, unitsTotal: 0, unitsDone: 0, unitsToday: 0, perDayPace: 5 }, '2026-11-01');
  assert.equal(p.perDay, 14);
  assert.equal(p.leftToday, 4);
  assert.equal(p.daysLeft, 5);
  assert.equal(p.finishBy, '2026-11-13');
  // 단원으로만 세는 자료
  const u = planOf({ pages_total: null, pages_done: 0, target_date: '2026-11-02' }, { doneToday: 0, unitsTotal: 6, unitsDone: 2, unitsToday: 0, perDayPace: null }, '2026-11-01');
  assert.equal(u.unit, '단원');
  assert.equal(u.perDay, 2);

  const c = new Client(base);
  const uid = await c.login();
  const day = studyToday();
  const b = (await c.post('/api/materials', { kind: 'book', title: '쎈 수학', pages_total: 100, target_date: addDays(day, 4) })).data;
  const { dailySummary } = await import('../server/routes/kakao.js');
  assert.match(await dailySummary(uid, 'today'), /자료 분량\n· 쎈 수학 \d+쪽/);
  assert.equal(b.target_date, addDays(day, 4));
  const units = (await c.post(`/api/materials/${b.id}/units`, { titles: ['1단원 수와 연산', '2단원 문자와 식'] })).data;
  assert.equal(units.length, 2);
  const s = (await c.post(`/api/materials/${b.id}/start`, {})).data;
  await c.post(`/api/materials/sessions/${s.id}/finish`, { page_to: 20, note: '2번 어려움', units: [units[0].id] });
  const today = (await c.get('/api/materials/today')).data;
  const item = today.items.find((x) => x.id === b.id);
  assert.equal(item.plan.doneToday, 20);
  assert.equal(item.plan.perDay, 20); // 100쪽 / 5일
  assert.equal(item.plan.leftToday, 0);
  const ins = (await c.get(`/api/materials/${b.id}/insight`)).data;
  assert.equal(ins.nextUnit.title, '2단원 문자와 식');
  assert.equal(ins.sittings, 1);
  assert.equal((await c.get(`/api/materials/${b.id}/history`)).data[0].note, '2번 어려움');
  // 2회독: 처음부터, 단원도 다시
  const again = (await c.post(`/api/materials/${b.id}/next-pass`, {})).data;
  assert.equal(again.pass_no, 2);
  assert.equal(again.pages_done, 0);
  assert.ok((await c.get(`/api/materials/${b.id}/units`)).data.every((x) => !x.done));
  // A printout followed only by 단원 is done when the last one is ticked.
  const pr = (await c.post('/api/materials', { kind: 'print', title: '단원 프린트' })).data;
  const pu = (await c.post(`/api/materials/${pr.id}/units`, { titles: ['A', 'B'] })).data;
  const s2 = (await c.post(`/api/materials/${pr.id}/start`, {})).data;
  assert.equal((await c.post(`/api/materials/sessions/${s2.id}/finish`, { units: pu.map((x) => x.id) })).data.done, true);
});

test('old counting book codes become random, and the old label still scans', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const b = (await c.post('/api/materials', { kind: 'book', title: '옛 라벨 책' })).data;
  await pool.query(`UPDATE materials SET code='B-0007' WHERE id=$1`, [b.id]);
  const { readFileSync } = await import('node:fs');
  await pool.query(readFileSync(new URL('../server/migrations/029_random_book_codes.sql', import.meta.url), 'utf8'));
  const now = (await c.get('/api/materials')).data.find((x) => x.id === b.id);
  assert.match(now.code, /^B-[2-9A-HJ-NP-Z]{5}$/);
  assert.ok(now.alt_codes.includes('B-0007'));
  assert.equal((await c.get('/api/materials/lookup/B-0007')).data.id, b.id);
  assert.ok(uid);
});

test('자료함 links: today share as a task (ticked when done), a book tied to a test, day records, watch feed, week page, weekly report', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const day = studyToday();
  const b = (await c.post('/api/materials', { kind: 'book', title: '개념 쎈', subject: '수학', pages_total: 100, target_date: addDays(day, 4) })).data;
  // The share becomes a task once; deleting it does not bring it back today.
  const tasks = (await c.get('/api/tasks')).data.filter((t) => t.material_id === b.id);
  assert.equal(tasks.length, 1);
  assert.match(tasks[0].title, /개념 쎈 20쪽/);
  assert.equal((await c.get('/api/tasks')).data.filter((t) => t.material_id === b.id).length, 1);
  // Doing the share ticks the task.
  const s = (await c.post(`/api/materials/${b.id}/start`, {})).data;
  // The watch feed shows the sitting while it runs.
  const token = (await pool.query('SELECT calendar_token FROM users WHERE id=$1', [uid])).rows[0].calendar_token;
  const live = (await (await fetch(`${base}/calendar/feed/${token}.json`)).json()).live;
  assert.equal(live.sitting.title, '개념 쎈');
  assert.equal(live.plans[0].left, 20);
  await c.post(`/api/materials/sessions/${s.id}/finish`, { page_to: 25 });
  assert.equal((await c.get('/api/tasks')).data.find((t) => t.material_id === b.id).completed, true);
  // Day records
  const days = (await c.get(`/api/materials/${b.id}/days`)).data;
  assert.equal(days.at(-1).pages, 25);
  // Tied to a test: finish its range (p.60) by the day before.
  const exam = (await c.post('/api/assessments', { title: '2학기 기말', subject: '수학', kind: 'exam', deadline: addDays(day, 6) })).data;
  const tied = (await c.patch(`/api/materials/${b.id}`, { exam_id: exam.id, range_end: 60 })).data;
  assert.equal(tied.exam_title, '2학기 기말');
  const item = (await c.get('/api/materials/today')).data.items.find((x) => x.id === b.id);
  assert.equal(item.plan.total, 60);
  assert.equal(item.plan.daysLeft, 6);
  // Week page and weekly report
  const page = await (await fetch(`${base}/calendar/feed/${token}.week`)).text();
  assert.match(page, /오늘 할 분량/);
  const { weeklySummary } = await import('../server/routes/kakao.js');
  assert.match(await weeklySummary(uid), /자료 진도\n· 개념 쎈 \+25쪽/);
});

test('tasks already made for a book are tied to it: no double task, finishing one moves the page, a sitting ticks covered ones', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const day = studyToday();
  const b = (await c.post('/api/materials', { kind: 'book', title: '쎈 수학', pages_total: 200, target_date: addDays(day, 9) })).data;
  // 분량 나누기 made these before (named after the book), not tied to it.
  const t1 = (await c.post('/api/tasks', { title: '쎈 수학 p.1–20', due_date: day })).data;
  const t2 = (await c.post('/api/tasks', { title: '쎈 수학 p.21–40', due_date: addDays(day, 1) })).data;
  await c.post('/api/tasks', { title: '영어 단어', due_date: day });
  await (await import('../server/routes/materials.js')).linkExistingTasks(uid);
  const list = (await c.get('/api/tasks')).data;
  assert.equal(list.find((t) => t.id === t1.id).material_id, b.id);
  assert.equal(list.find((t) => t.id === t2.id).material_id, b.id);
  // The book already has today's task: no extra daily-share task.
  assert.equal(list.filter((t) => t.material_id === b.id && t.due_date === day).length, 1);
  // Finishing the task moves the book to p.20.
  await c.patch(`/api/tasks/${t1.id}`, { completed: true });
  assert.equal((await c.get(`/api/materials/lookup/${b.code}`)).data.pages_done, 20);
  // A sitting that reaches p.45 ticks the p.21–40 task.
  const s = (await c.post(`/api/materials/${b.id}/start`, {})).data;
  await c.post(`/api/materials/sessions/${s.id}/finish`, { page_to: 45 });
  assert.equal((await c.get(`/api/materials/${b.id}/tasks`)).data.find((t) => t.id === t2.id).completed, true);
  // 분량 나누기 straight from a book ties the tasks.
  const r = await c.post('/api/study/split', { title: '쎈 수학', start: 46, end: 60, from: day, to: addDays(day, 2), weekdays: [0, 1, 2, 3, 4, 5, 6], material_id: b.id });
  assert.equal(r.status, 201);
  assert.ok((await c.get(`/api/materials/${b.id}/tasks`)).data.filter((t) => /p\.4[6-9]|p\.5/.test(t.title)).length >= 1);
});


test('existing tasks can be assigned to a book in bulk with explicit page ranges and stay in sync', async () => {
  const c = new Client(base);
  await c.login();
  const day = studyToday();
  const book = (await c.post('/api/materials', { kind: 'book', title: '수학 개념서', pages_total: 300 })).data;
  const first = (await c.post('/api/tasks', { title: '숙제 A', due_date: day })).data;
  const second = (await c.post('/api/tasks', { title: '숙제 B', due_date: addDays(day, 1) })).data;

  const available = (await c.get(`/api/materials/${book.id}/available-tasks`)).data;
  assert.ok(available.some((x) => x.id === first.id));
  assert.ok(available.some((x) => x.id === second.id));

  const assigned = await c.post(`/api/materials/${book.id}/assign-tasks`, {
    assignments: [
      { task_id: first.id, page_from: 1, page_to: 20 },
      { task_id: second.id, page_from: 21, page_to: 40 },
    ],
  });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.data.linked, 2);

  let linked = (await c.get(`/api/materials/${book.id}/tasks`)).data;
  assert.equal(linked.find((x) => x.id === first.id).material_page_from, 1);
  assert.equal(linked.find((x) => x.id === first.id).material_page_to, 20);
  assert.equal(linked.find((x) => x.id === second.id).material_page_to, 40);

  // Completing an assigned task advances the book to that task's explicit end page.
  await c.patch(`/api/tasks/${first.id}`, { completed: true });
  assert.equal((await c.get(`/api/materials/lookup/${book.code}`)).data.pages_done, 20);

  // A scan that moves beyond the second range completes the matching task.
  const sitting = (await c.post(`/api/materials/${book.id}/start`, {})).data;
  await c.post(`/api/materials/sessions/${sitting.id}/finish`, { page_to: 45 });
  linked = (await c.get(`/api/materials/${book.id}/tasks`)).data;
  assert.equal(linked.find((x) => x.id === second.id).completed, true);

  // A different account cannot attach another user's task to their own book.
  const other = new Client(base);
  await other.login();
  const otherBook = (await other.post('/api/materials', { kind: 'book', title: '다른 사람 책' })).data;
  const forbidden = await other.post(`/api/materials/${otherBook.id}/assign-tasks`, {
    assignments: [{ task_id: first.id, page_from: 1, page_to: 20 }],
  });
  assert.equal(forbidden.status, 400);
});

test('app website passkey handoff creates an account-bound short-lived ticket', async () => {
  const c = new Client(base);
  const uid = await c.login();
  const response = await c.post('/api/auth/native-step-up-ticket', {});
  assert.equal(response.status, 200);
  assert.equal(typeof response.data.ticket, 'string');
  assert.ok(response.data.ticket.length >= 32);
  assert.equal(response.data.expiresIn, 120);

  const other = new Client(base);
  await other.login();
  const denied = await other.post('/api/auth/native-step-up-exchange', { ticket: response.data.ticket });
  assert.equal(denied.status, 401);

  const anonymous = new Client(base);
  const unauthenticated = await anonymous.post('/api/auth/native-step-up-ticket', {});
  assert.equal(unauthenticated.status, 401);
});


test('preprinted random labels can be claimed once by materials or L-files and released when deleted', async () => {
  const c = new Client(base);
  await c.login();

  const generated = await c.post('/api/materials/labels/batch', { count: 3 });
  assert.equal(generated.status, 201);
  assert.equal(generated.data.codes.length, 3);
  assert.ok(generated.data.codes.every((code) => /^[2-9A-HJ-NP-Z]{4}(?:-[2-9A-HJ-NP-Z]{4}){2}$/.test(code)));

  const book = (await c.post('/api/materials', {
    kind: 'book',
    title: 'ISBN 없는 제본 자료',
    pages_total: 80,
    reserved_code: generated.data.codes[0],
  })).data;
  assert.equal(book.code, generated.data.codes[0]);

  const folder = (await c.post('/api/materials/folders', {
    name: '수학 L자파일',
    subject: '수학',
    color: 'blue',
    location: '책상 왼쪽',
    reserved_code: generated.data.codes[1],
  })).data;
  assert.equal(folder.code, generated.data.codes[1]);
  assert.equal((await c.get('/api/materials/folders/lookup/' + encodeURIComponent(folder.code))).data.id, folder.id);

  const added = await c.post('/api/materials/folders/' + folder.id + '/items', {
    material_ids: [book.id],
    pocket: '앞쪽',
  });
  assert.equal(added.data.added, 1);
  const contents = (await c.get('/api/materials/folders/' + folder.id + '/items')).data;
  assert.equal(contents.length, 1);
  assert.equal(contents[0].id, book.id);

  const available = (await c.get('/api/materials/labels/available')).data.map((x) => x.code);
  assert.ok(!available.includes(generated.data.codes[0]));
  assert.ok(!available.includes(generated.data.codes[1]));
  assert.ok(available.includes(generated.data.codes[2]));

  const reused = await c.post('/api/materials', {
    kind: 'print',
    title: '중복 바코드 등록 시도',
    reserved_code: generated.data.codes[0],
  });
  assert.equal(reused.status, 400);

  const other = new Client(base);
  await other.login();
  assert.equal((await other.get('/api/materials/folders/' + folder.id + '/items')).status, 404);
  assert.equal((await other.get('/api/materials/folders/lookup/' + encodeURIComponent(folder.code))).status, 404);
  const otherFolder = (await other.post('/api/materials/folders', { name: '다른 계정 파일' })).data;
  const crossAccount = await other.post('/api/materials/folders/' + otherFolder.id + '/items', { material_ids: [book.id] });
  assert.equal(crossAccount.status, 400);

  await c.del('/api/materials/folders/' + folder.id);
  await c.del('/api/materials/' + book.id);
  const released = (await c.get('/api/materials/labels/available')).data.map((x) => x.code);
  assert.ok(released.includes(generated.data.codes[0]));
  assert.ok(released.includes(generated.data.codes[1]));
});


test('L-file supports moving multiple selected materials together', async () => {
  const c = new Client(base);
  await c.login();
  const a = (await c.post('/api/materials', { kind: 'print', title: '통합 자료 A' })).data;
  const b = (await c.post('/api/materials', { kind: 'book', title: '통합 자료 B' })).data;
  const source = (await c.post('/api/materials/folders', { name: '이동 전 파일' })).data;
  const target = (await c.post('/api/materials/folders', { name: '이동 후 파일' })).data;
  await c.post('/api/materials/folders/' + source.id + '/items', { material_ids: [a.id, b.id], note: '공통 메모' });
  const moved = await c.post('/api/materials/folders/' + source.id + '/move-items', {
    target_folder_id: target.id, material_ids: [a.id, b.id],
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.moved, 2);
  assert.equal((await c.get('/api/materials/folders/' + source.id + '/items')).data.length, 0);
  const rows = (await c.get('/api/materials/folders/' + target.id + '/items')).data;
  assert.deepEqual(rows.map((x) => x.id).sort(), [a.id, b.id].sort());
  assert.ok(rows.every((x) => x.folder_note === '공통 메모'));
  assert.equal((await c.get('/api/materials/lookup/' + a.code)).data.id, a.id);
});

test('material lending records checkout, due date, return, and preserves the catalog item', async () => {
  const c = new Client(base);
  await c.login();
  const material = (await c.post('/api/materials', { kind: 'book', title: '대여 기록용 책' })).data;
  const created = await c.post('/api/materials/' + material.id + '/loans', {
    borrower: '친구', due_at: addDays(todayKST(), 5), note: '수업 후 반납',
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.borrower, '친구');
  assert.equal(created.data.due_at, addDays(todayKST(), 5));
  const duplicate = await c.post('/api/materials/' + material.id + '/loans', { borrower: '다른 사람' });
  assert.equal(duplicate.status, 400, 'only one active checkout is allowed');
  const current = (await c.get('/api/materials')).data.find((x) => x.id === material.id);
  assert.equal(current.lent_to, '친구');
  const returned = await c.post('/api/materials/' + material.id + '/loans/return', {});
  assert.equal(returned.status, 200);
  assert.ok(returned.data.returned_at);
  const history = (await c.get('/api/materials/' + material.id + '/loans')).data;
  assert.equal(history.length, 1);
  assert.ok(history[0].returned_at);
  const stillThere = await c.get('/api/materials/lookup/' + material.code);
  assert.equal(stillThere.status, 200);
  assert.equal(stillThere.data.id, material.id);
  assert.equal(stillThere.data.lent_to, '');
});

test('legacy lent_to values can be closed without losing their borrower name', async () => {
  const c = new Client(base);
  await c.login();
  const material = (await c.post('/api/materials', { kind: 'book', title: '이전 대여 기록 책', lent_to: '기존 대여자' })).data;
  const result = await c.post('/api/materials/' + material.id + '/loans/legacy-return', {});
  assert.equal(result.status, 200);
  assert.equal(result.data.borrower, '기존 대여자');
  assert.ok(result.data.returned_at);
  const history = (await c.get('/api/materials/' + material.id + '/loans')).data;
  assert.equal(history.length, 1);
  assert.equal(history[0].borrower, '기존 대여자');
  const current = (await c.get('/api/materials')).data.find((x) => x.id === material.id);
  assert.equal(current.lent_to, '');
});

test('L-file contents can be edited and moved without deleting the catalogued material', async () => {
  const c = new Client(base);
  await c.login();
  const item = (await c.post('/api/materials', { kind: 'print', title: '과학 실험지', subject: '과학' })).data;
  const source = (await c.post('/api/materials/folders', { name: '과학 파일' })).data;
  const target = (await c.post('/api/materials/folders', { name: '실험 자료 파일' })).data;
  await c.post('/api/materials/folders/' + source.id + '/items', { material_ids: [item.id], pocket: '앞쪽', note: '1학기' });

  const edited = await c.patch('/api/materials/folders/' + source.id + '/items/' + item.id, {
    note: '2학기 실험', sort: 4,
  });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.note, '2학기 실험');
  assert.equal(edited.data.sort, 4);

  const moved = await c.post('/api/materials/folders/' + source.id + '/items/' + item.id + '/move', {
    target_folder_id: target.id,
  });
  assert.equal(moved.status, 200);
  assert.equal((await c.get('/api/materials/folders/' + source.id + '/items')).data.length, 0);
  const inTarget = (await c.get('/api/materials/folders/' + target.id + '/items')).data;
  assert.equal(inTarget.length, 1);
  assert.equal(inTarget[0].id, item.id);
  assert.equal(inTarget[0].folder_note, '2학기 실험');
  assert.equal((await c.get('/api/materials/lookup/' + item.code)).data.id, item.id);

  const other = new Client(base);
  await other.login();
  const forbidden = await c.post('/api/materials/folders/' + source.id + '/items/' + item.id + '/move', {
    target_folder_id: (await other.post('/api/materials/folders', { name: '타인 파일' })).data.id,
  });
  assert.equal(forbidden.status, 404);
});

test('books found by a shelf photo (spine text) and by a cover picture fingerprint', async () => {
  const c = new Client(base);
  await c.login();
  const sigOf = (fill, hash) => `${Buffer.from(Array.from({ length: 72 }, (_, i) => fill(i))).toString('base64')}.${hash}`;
  const red = sigOf((i) => (i === 20 ? 200 : i === 50 ? 55 : 0), 'ff00ff00ff00ff00');
  const blue = sigOf((i) => (i === 40 ? 230 : i === 5 ? 25 : 0), '0f0f0f0f0f0f0f0f');
  const a = (await c.post('/api/materials', { kind: 'book', title: '쎈 수학 3-2', cover_sig: red })).data;
  const b = (await c.post('/api/materials', { kind: 'book', title: '개념원리 중학수학', cover_sig: blue })).data;
  await c.post('/api/materials', { kind: 'book', title: '오투 과학 3-2' });
  // Shelf: OCR of three spines (one misread, one unknown book).
  const shelf = (await c.post('/api/materials/shelf', { texts: ['썬 수학 3-2', '개념원리 중학수학', '전혀 다른 책'] })).data;
  assert.deepEqual(shelf.map((x) => x.id).sort(), [a.id, b.id].sort());
  // Cover fingerprint alone finds the red book; a near copy still matches.
  const near = sigOf((i) => (i === 20 ? 180 : i === 50 ? 60 : i === 51 ? 15 : 0), 'ff00ff00ff00ff01');
  const m = (await c.post('/api/materials/match', { text: '', sig: near })).data;
  assert.equal(m[0].id, a.id);
  assert.equal((await c.post('/api/materials/match', { text: '' })).status, 400);
});

test('supplies shows items due today, including academy-day items', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST(4); // the app's day turns at 4 am
  const weekday = new Date(today + 'T12:00:00+09:00').getDay();

  const academy = await c.post('/api/recurring-events', {
    title: '아르키매스 수학학원', category: '학원', weekday,
    start_time: '23:00', end_time: '23:59',
  });
  assert.equal(academy.status, 201);

  const supply = await c.post('/api/supplies', { title: '수학 학원 교재', academy: '아르키매스' });
  assert.equal(supply.status, 201);
  const dated = await c.post('/api/supplies', { title: '오늘만 챙길 준비물', date: today });
  assert.equal(dated.status, 201);

  const result = await c.get('/api/supplies');
  assert.equal(result.status, 200);
  // Today's list: what is still ahead today (the academy later on, today's dated item).
  assert.equal(result.data.today.day, today);
  // After 10 pm only the next school day's list is shown.
  const late = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', hour12: false }).format(new Date())) >= 22;
  if (late) { assert.equal(result.data.today.items.length, 0); return; }
  assert.ok(result.data.today.items.some((x) => x.id === supply.data.id), 'academy preparation appears on the academy day');
  assert.ok(result.data.today.items.some((x) => x.id === dated.data.id), 'one-off preparation appears on its selected day');
});


test('supplies: ISBN barcode also packs a linked book', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const isbn = '9788967471234';
  const book = (await c.post('/api/materials', { kind: 'book', title: 'ISBN 교재', isbn: '978-89-6747-1234' })).data;
  const made = await c.post('/api/supplies', { date: today, links: ['m:' + book.id] });
  assert.equal(made.status, 201);
  const scanned = await c.post(`/api/supplies/${made.data.id}/pack-scan`, { day: today, code: isbn });
  assert.equal(scanned.status, 200);
  assert.equal(scanned.data.complete, true);
  assert.equal(scanned.data.name, 'ISBN 교재');
  assert.equal((await c.get('/api/materials')).data.find((m) => m.id === book.id).location, '가방');
});


test('night move: a label tells what it is and where it is, and can be moved anywhere', async () => {
  const c = new Client(base);
  await c.login();
  const m = (await c.post('/api/materials', { kind: 'print', title: '야간 정리 학습지', location: '책상' })).data;
  const f = (await c.post('/api/materials/folders', { name: '영어 L자파일', location: '가방' })).data;
  assert.equal((await c.get(`/api/materials/where/${m.code}`)).data.location, '책상');
  const places = (await c.get('/api/materials/places')).data;
  assert.ok(places.includes('가방') && places.includes('독서실 사물함') && places.includes('책상'));
  const moved = await c.post('/api/materials/move', { code: `https://x.test/s/t?c=${m.code}`, location: '독서실 사물함' });
  assert.equal(moved.status, 200);
  assert.equal((await c.get(`/api/materials/where/${m.code}`)).data.location, '독서실 사물함');
  const fm = await c.post('/api/materials/move', { code: f.code, location: '책장' });
  assert.equal(fm.data.kind, 'folder');
  assert.equal((await c.post('/api/materials/move', { code: m.code, location: ' ' })).status, 400);
  assert.equal((await c.get('/api/materials/where/NOPE-0000')).status, 404);
});

test('homework: a standalone book task is completed by its page range but is not converted into a repeating academy item', async () => {
  const c = new Client(base);
  await c.login();
  await startAcademyForTest(c);
  const today = todayKST();
  const book = (await c.post('/api/materials', { kind: 'book', title: '숙제 문제집', pages_total: 200 })).data;
  assert.equal((await c.get(`/api/materials/${book.id}/homework`)).data.series, null);
  const created = await c.post('/api/tasks', { title: '문제집 10-20쪽', due_date: today, material_id: book.id, material_page_from: 10, material_page_to: 20 });
  assert.equal(created.status, 201);
  const s = (await c.post(`/api/materials/${book.id}/start`, {})).data;
  const fin = (await c.post(`/api/materials/sessions/${s.id}/finish`, { page_to: 22 })).data;
  assert.equal(fin.homework, null, 'an unlinked task must not be reported as academy repeating homework');
  const tasks = (await c.get('/api/tasks')).data;
  const task = tasks.find((x) => x.id === created.data.id);
  assert.equal(task.completed, true, 'reaching the assigned book range completes the standalone task');
  const hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.series, null, 'a standalone task must not create a repeating homework series');
  assert.equal(hw.open.length, 0);
});
test('homework: an unfinished one and the next one written become one task, the time added up', async () => {
  const c = new Client(base);
  await c.login();
  const book = (await c.post('/api/materials', { kind: 'book', title: '쌓기 교재', pages_total: 300 })).data;
  const old = (await c.post('/api/tasks', { title: '쌓기 교재 1–10쪽', due_date: addDays(todayKST(), -1), material_id: book.id, material_page_from: 1, material_page_to: 10, duration_minutes: 40 })).data;
  const next = await c.post(`/api/materials/${book.id}/homework`, { page_from: 11, page_to: 20, due_date: addDays(todayKST(), 2) });
  assert.equal(next.status, 201);
  const tasks = (await c.get('/api/tasks?all=1')).data.filter((t) => t.material_id === book.id);
  assert.equal(tasks.length, 1, 'shown once');
  assert.ok(!tasks.some((t) => t.id === old.id));
  assert.equal(tasks[0].duration_minutes, 70);
  assert.match(tasks[0].title, /1–10, 11–20쪽/);
  assert.equal(tasks[0].material_page_to, 20);
});
test('homework: a 반복 숙제 tied to a book — scan fills its range, reaching it completes, same class never re-asks', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const academy = await startAcademyForTest(c);
  const today = todayKST();
  const eventsBefore = await pool.query('SELECT count(*)::int AS count FROM recurring_events WHERE user_id=$1', [userId]);
  const book = (await c.post('/api/materials', { kind: 'book', title: '아키 교재', pages_total: 300 })).data;
  const r = await c.post('/api/tasks/routines', { title: '아키', weekdays: [0, 1, 2, 3, 4, 5, 6], material_id: book.id });
  assert.equal(r.status, 201);
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: r.data.id })).status, 200);
  // An unrelated/manual task on the same book must never override the academy-linked routine.
  await c.post('/api/tasks', { title: '델타 물리1 · 잘못 연결된 숙제', due_date: todayKST(), material_id: book.id, material_page_from: 80, material_page_to: 90 });
  let hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.routine.title, '아키');
  assert.equal(hw.current, null, 'unlinked task must not appear as this academy homework');
  assert.equal(hw.ask, true);
  assert.ok(hw.fill);
  const filled = await c.post(`/api/materials/${book.id}/homework`, { page_from: 1, page_to: 10, prompt_key: hw.prompt_key });
  assert.equal(filled.status, 201);
  assert.equal(filled.data.due_date, addDays(todayKST(), 1), "homework given today goes on the repeating homework's next day");
  assert.match(filled.data.title, /^아키 · 아키 교재 1–10쪽/);
  hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.current.id, filled.data.id);
  assert.equal(hw.ask, false, "once this class's homework is entered, the form does not reopen for the same class");
  assert.equal(hw.prompt_done, true);
  const s = (await c.post(`/api/materials/${book.id}/start`, {})).data;
  const fin = (await c.post(`/api/materials/sessions/${s.id}/finish`, { page_to: 10 })).data;
  assert.equal(fin.homework.count, 1);
  const completedTask = (await c.get('/api/tasks')).data.find((x) => x.id === filled.data.id);
  assert.equal(completedTask.completed, true, 'the linked repeating schedule item is checked');
  assert.equal(completedTask.title, '아키 · 아키 교재 · 1–10쪽', 'the page range is appended once to the repeating item name');
  assert.equal(completedTask.routine_id, r.data.id, 'the repeating schedule link is preserved');
  const eventsAfter = await pool.query('SELECT count(*)::int AS count FROM recurring_events WHERE user_id=$1', [userId]);
  assert.equal(eventsAfter.rows[0].count, eventsBefore.rows[0].count, 'finishing homework must not create an academic/calendar event');
  hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.current, null);
  assert.equal(hw.prompt_done, true, "this class's homework stays handled after it is completed");
  assert.equal(hw.can_enter_next, false, "the next class's homework is only entered after that class starts");
  assert.equal(hw.ask, false, 'completing homework does not reopen the form for the same class');
  // Untie: open routine tasks drop the book.
  const rid = (await c.get('/api/tasks/routines')).data.find((x) => x.title === '아키').id;
  assert.equal((await c.patch(`/api/tasks/routines/${rid}`, { material_id: null })).status, 200);
  assert.equal((await c.get(`/api/materials/${book.id}/homework`)).data.fill, null);
});

test('학원 숙제는 한 회차에 한 번만 입력하고, 완료해도 같은 회차 폼을 다시 열지 않는다', async () => {
  const c = new Client(base);
  await c.login();
  const academy = await startAcademyForTest(c);
  const book = (await c.post('/api/materials', { kind: 'book', title: '다음 숙제 교재', pages_total: 200 })).data;
  const routine = (await c.post('/api/tasks/routines', {
    title: '오늘 반복 숙제', weekdays: [0, 1, 2, 3, 4, 5, 6], material_id: book.id,
  })).data;
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: routine.id })).status, 200);
  const first = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.ok(first.fill);
  assert.equal(first.ask, true, 'after class starts, this occurrence asks for its homework range');
  const assigned = await c.post(`/api/materials/${book.id}/homework`, {
    page_from: 1, page_to: 10, prompt_key: first.prompt_key,
  });
  assert.equal(assigned.status, 201);
  // Entering this class's homework closes its prompt; the form must not reopen.
  const afterEnter = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(afterEnter.prompt_done, true);
  assert.equal(afterEnter.ask, false, 'the same class never asks for homework twice');
  assert.equal(afterEnter.can_enter_next, false, 'no entering a future class homework in advance');
  // Completing it must not reopen the form or pull the next class forward.
  assert.equal((await c.patch(`/api/tasks/${assigned.data.id}`, { completed: true })).status, 200);
  const next = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(next.academy_started, true);
  assert.equal(next.registered?.completed, true);
  assert.equal(next.prompt_done, true);
  assert.equal(next.can_enter_next, false);
  assert.equal(next.ask, false, 'completing homework does not reopen entry for the same class');
});

// Between midnight and 4 a.m. (KST) the class day and the app's day differ; this flow is checked in the daytime.
test('반복 숙제 요일이 학원 수업 요일보다 하루 빠르면 해당 회차의 숙제 항목을 찾아 입력한다', { skip: new Date(Date.now() + 9 * 3600e3).getUTCHours() < 4 && '자정–새벽 4시' }, async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST(4);
  const yday = addDays(today, -1);
  const academy = (await c.post('/api/recurring-events', {
    title: '오늘 영어학원', category: '학원', weekday: weekdayOf(today), start_time: '00:00', end_time: '23:59',
  })).data;
  const book = (await c.post('/api/materials', { kind: 'book', title: '전국연합 영어', pages_total: 300 })).data;
  const routine = (await c.post('/api/tasks/routines', { title: '영어 반복 숙제', weekdays: [weekdayOf(yday)], material_id: book.id })).data;
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: routine.id })).status, 200);
  // A blank slot from before the class, and the repeating homework's own next day after it.
  await pool.query(`INSERT INTO tasks(id,user_id,title,due_date,material_id,material_ids,routine_id,all_day,created_at,updated_at)
    SELECT gen_random_uuid(), user_id, '영어 반복 숙제 · 전국연합 영어', $2, id, ARRAY[id], $3, true, now(), now() FROM materials WHERE id=$1`, [book.id, yday, routine.id]);
  const nextDay = addDays(today, 6);
  const slot = (await c.get('/api/tasks')).data.find((t) => t.routine_id === routine.id && t.due_date.slice(0, 10) === nextDay);
  assert.ok(slot, 'the schedule made the next 반복 숙제 day');
  const hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.academy_name, '오늘 영어학원');
  assert.equal(hw.ask, true);
  const assigned = await c.post(`/api/materials/${book.id}/homework`, { ranges: [{ from: 30, to: 32 }, { from: 1, to: 5 }, { from: 12, to: 20 }], prompt_key: hw.prompt_key });
  assert.equal(assigned.status, 201);
  assert.equal(assigned.data.id, slot.id, "the homework goes on the repeating homework's own day; only the pages are added");
  assert.equal(assigned.data.due_date, nextDay);
  assert.match(assigned.data.title, /1–5, 12–20, 30–32쪽/, 'three ranges in one book, in page order');
  const again = await c.post(`/api/materials/${book.id}/homework`, { page_from: 21, page_to: 30, prompt_key: hw.prompt_key });
  assert.equal(again.status, 400, 'one entry per class');
  const after = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(after.prompt_done, true);
  assert.equal(after.registered?.id, slot.id, 'the entered homework is shown for this class');

  // 숙제 없음 closes the class even when the schedule made no slot, and the scan then starts studying.
  const academy2 = (await c.post('/api/recurring-events', { title: '오늘 영어학원 2', category: '학원', weekday: weekdayOf(today), start_time: '00:00', end_time: '23:59' })).data;
  const book2 = (await c.post('/api/materials', { kind: 'book', title: '영어 보조 교재', pages_total: 100 })).data;
  const routine2 = (await c.post('/api/tasks/routines', { title: '영어 보조 반복 숙제', weekdays: [weekdayOf(addDays(today, 3))], material_id: book2.id })).data;
  assert.equal((await c.put(`/api/materials/academy-links/${academy2.id}`, { routine_id: routine2.id })).status, 200);
  const hw2 = (await c.get(`/api/materials/${book2.id}/homework`)).data;
  assert.equal(hw2.ask, true);
  const none = await c.post(`/api/materials/${book2.id}/homework/none`, { prompt_key: hw2.prompt_key });
  assert.equal(none.status, 200);
  assert.equal(none.data.prompt_done, true);
  assert.equal(none.data.no_homework, true);
  assert.equal(none.data.ask, false);
  const days = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === routine2.id).sort((x, y) => x.due_date.localeCompare(y.due_date));
  const firstDay = addDays(today, 3);
  assert.ok(!days.some((t) => t.due_date === firstDay), "the repeating homework's own day for this class is taken off the list");
  assert.ok(days.every((t) => !t.completed && !/숙제 없음/.test(t.title)), 'later days are not touched');
  const res = (await c.post('/api/materials/resolve', { code: book2.code, autostart: true })).data;
  assert.ok(res.started, 'after 숙제 없음 the next scan starts studying');
});

test('반복 숙제 with several books: one task per book each day, each filled in by scanning its own book', async () => {
  const c = new Client(base);
  await c.login();
  const academy = await startAcademyForTest(c);
  const a = (await c.post('/api/materials', { kind: 'book', title: '책 A', pages_total: 100 })).data;
  const b = (await c.post('/api/materials', { kind: 'book', title: '책 B', pages_total: 100 })).data;
  const r = (await c.post('/api/tasks/routines', { title: '학원', weekdays: [0, 1, 2, 3, 4, 5, 6] })).data;
  assert.equal((await c.patch(`/api/tasks/routines/${r.id}`, { material_ids: [a.id, b.id] })).status, 200);
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: r.id })).status, 200);
  const today = todayKST();
  const mine = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && t.due_date.slice(0, 10) === today);
  assert.deepEqual(mine.map((t) => t.material_id).sort(), [a.id, b.id].sort());
  const ahw = (await c.get(`/api/materials/${a.id}/homework`)).data;
  const fa = await c.post(`/api/materials/${a.id}/homework`, { page_from: 1, page_to: 5, prompt_key: ahw.prompt_key });
  assert.match(fa.data.title, /^학원 · 책 A 1–5쪽/);
  assert.ok((await c.get(`/api/materials/${b.id}/homework`)).data.fill);
  assert.equal((await c.get('/api/tasks/routines')).data.find((x) => x.id === r.id).material_titles.length, 2);
});

test('a scanned book can be put into a 반복 숙제 right from the scan', async () => {
  const c = new Client(base);
  await c.login();
  const academy = await startAcademyForTest(c);
  const book = (await c.post('/api/materials', { kind: 'book', title: '스캔 연결 책', pages_total: 50 })).data;
  const r = (await c.post('/api/tasks/routines', { title: '수학학원', weekdays: [0, 1, 2, 3, 4, 5, 6] })).data;
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: r.id })).status, 200);
  assert.ok((await c.get('/api/materials/routines-for-scan')).data.some((x) => x.id === r.id));
  const hw = await c.post(`/api/materials/${book.id}/homework/routine`, { routine_id: r.id });
  assert.equal(hw.status, 200);
  assert.equal(hw.data.routine.title, '수학학원');
  assert.ok(hw.data.fill);
  assert.equal(hw.data.ask, true);
});

test('숙제 없음: a 반복 숙제 day with no homework is closed from the scan, and the next day is asked next', async () => {
  const c = new Client(base);
  await c.login();
  const academy = await startAcademyForTest(c);
  const book = (await c.post('/api/materials', { kind: 'book', title: '없음 책', pages_total: 50 })).data;
  const r = (await c.post('/api/tasks/routines', { title: '영어학원', weekdays: [0, 1, 2, 3, 4, 5, 6], material_ids: [book.id] })).data;
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: r.id })).status, 200);
  const hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  const first = (await c.get('/api/tasks')).data.find((t) => t.routine_id === r.id && t.due_date.slice(0, 10) === addDays(todayKST(), 1));
  const after = await c.post(`/api/materials/${book.id}/homework/none`, { prompt_key: hw.prompt_key });
  assert.equal(after.status, 200);
  assert.equal(after.data.fill, null, 'the next scheduled homework is not exposed before its due day');
  const all = (await c.get('/api/tasks')).data;
  assert.equal(all.find((t) => t.id === first.id), undefined, 'that day is simply taken off the repeating homework');
  assert.ok(!all.some((t) => /숙제 없음/.test(t.title)), 'no placeholder task is left behind');
  // 숙제 있었어요 puts the day back.
  const back = await c.post(`/api/materials/${book.id}/homework/reopen`, { prompt_key: hw.prompt_key });
  assert.equal(back.status, 200);
  assert.ok((await c.get('/api/tasks')).data.some((t) => t.routine_id === first.routine_id && t.due_date === first.due_date && !t.completed), 'the day comes back when there was homework after all');
});

test('학원 숙제 한눈에: 입력한 학원 숙제만, 학원 이름·범위·남은 쪽수와 함께', async () => {
  const c = new Client(base);
  await c.login();
  const academy = await startAcademyForTest(c);
  const book = (await c.post('/api/materials', { kind: 'book', title: '개요 교재', pages_total: 200 })).data;
  const routine = (await c.post('/api/tasks/routines', { title: '개요 학원 숙제', weekdays: [0, 1, 2, 3, 4, 5, 6], material_id: book.id })).data;
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: routine.id })).status, 200);
  assert.equal((await c.get('/api/materials/homework-overview')).data.length, 0, 'nothing until a range is entered');
  const hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  await c.post(`/api/materials/${book.id}/homework`, { page_from: 11, page_to: 20, prompt_key: hw.prompt_key });
  const list = (await c.get('/api/materials/homework-overview')).data;
  assert.equal(list.length, 1);
  assert.equal(list[0].academy, '테스트 학원');
  assert.equal(list[0].material_title, '개요 교재');
  assert.equal(list[0].left, 10);
  await c.post('/api/tasks', { title: '일반 할 일', due_date: todayKST() });
  assert.equal((await c.get('/api/materials/homework-overview')).data.length, 1, 'ordinary tasks are not academy homework');
});


test('키오스크 학원 숙제: a class over today is asked, saved from the kiosk with its token, then not asked again', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const now = new Date(Date.now() + 9 * 3600e3);
  const nm = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (nm < 40) return;
  const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const academy = (await c.post('/api/recurring-events', { title: '끝난 학원', category: '학원', weekday: now.getUTCDay(), start_time: hh(nm - 35), end_time: hh(nm - 5) })).data;
  const book = (await c.post('/api/materials', { kind: 'book', title: '끝난반 교재', pages_total: 300 })).data;
  const r = await c.post('/api/tasks/routines', { title: '끝난반', weekdays: [now.getUTCDay()], material_id: book.id });
  await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: r.data.id });
  await pool.query(`UPDATE academy_homework_links SET created_at = now() - interval '30 days' WHERE academy_event_id=$1`, [academy.id]);
  const { token } = (await c.post('/api/kiosk/pair', {})).data;
  const k = new Client(base);
  const h = { 'x-kiosk-token': token };
  const due = (await k.request('GET', '/api/kiosk/homework-due', undefined, h)).data;
  const it = due.find((x) => x.material_id === book.id);
  assert.ok(it, JSON.stringify(due));
  const saved = await k.request('POST', `/api/materials/${book.id}/homework`, { prompt_key: it.prompt_key, ranges: [{ from: 1, to: 12 }] }, h);
  assert.ok(saved.status < 300, JSON.stringify(saved.data));
  const again = (await k.request('GET', '/api/kiosk/homework-due', undefined, h)).data;
  assert.ok(!again.some((x) => x.material_id === book.id), JSON.stringify(again));
  const t = await pool.query(`SELECT material_page_from, material_page_to FROM tasks WHERE user_id=$1 AND material_id=$2 AND material_page_to IS NOT NULL`, [userId, book.id]);
  assert.ok(t.rows.length >= 1);
});

test('키오스크 학원 숙제: 수업이 일찍 끝나 자리에 돌아오면 끝나는 시간 전이라도 숙제 입력이 뜬다', async () => {
  const c = new Client(base);
  await c.login();
  await glSeat();
  const now = new Date(Date.now() + 9 * 3600e3);
  const weekday = now.getUTCDay();
  const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const nm = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (nm < 5 || nm > 23 * 60 + 50) return; // too close to midnight to place a class around now
  const academy = (await c.post('/api/recurring-events', { title: '일찍 끝난 학원', category: '학원', weekday, start_time: hh(Math.max(0, nm - 5)), end_time: hh(Math.min(1439, nm + 8)) })).data;
  const book = (await c.post('/api/materials', { kind: 'book', title: '일찍반 교재', pages_total: 300 })).data;
  const r = await c.post('/api/tasks/routines', { title: '일찍반', weekdays: [weekday], material_id: book.id });
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: r.data.id })).status, 200);
  await pool.query(`UPDATE academy_homework_links SET created_at = now() - interval '30 days' WHERE academy_event_id=$1`, [academy.id]);
  const before = (await c.get('/api/kiosk/homework-due')).data;
  assert.ok(!before.some((x) => x.material_id === book.id), 'class not over, not back yet');
  await c.post('/api/kiosk/seat', { state: 'seated' });
  const after = (await c.get('/api/kiosk/homework-due')).data;
  assert.ok(after.some((x) => x.material_id === book.id), JSON.stringify(after));
});

test('학원이 일찍 끝남: the class ends now for today and the parents hear it', async () => {
  const c = new Client(base);
  await c.login();
  const now = new Date(Date.now() + 9 * 3600e3);
  const nm = now.getUTCHours() * 60 + now.getUTCMinutes();
  if (nm < 10 || nm > 23 * 60) return;
  const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const ev = (await c.post('/api/recurring-events', { title: '일찍 학원', category: '학원', weekday: now.getUTCDay(), start_time: hh(nm - 10), end_time: hh(Math.min(1439, nm + 40)) })).data;
  const r = await c.post('/api/kiosk/academy-early', { event_id: ev.id });
  assert.equal(r.status, 200);
  const today = todayKST();
  const wk = (await c.get(`/api/schedule/week?from=${today}&days=1`)).data;
  const b = wk.days[0].blocks.find((x) => x.id === ev.id);
  assert.ok(b && b.end <= nm + 1, JSON.stringify(b));
});

test('학원 숙제: 수업이 시작된 회차는 이전 숙제가 남아 있어도 입력창이 뜨고, 다음 수업 전까지 열려 있다', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const yday = new Date(Date.parse(`${today}T12:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const weekday = new Date(`${yday}T12:00:00Z`).getUTCDay();
  const academy = (await c.post('/api/recurring-events', { title: '어제 학원', category: '학원', weekday, start_time: '18:00', end_time: '20:00' })).data;
  const book = (await c.post('/api/materials', { kind: 'book', title: '어제 교재', pages_total: 300 })).data;
  const r = await c.post('/api/tasks/routines', { title: '어제반', weekdays: [weekday], material_id: book.id });
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: r.data.id })).status, 200);
  await pool.query(`UPDATE academy_homework_links SET created_at = now() - interval '30 days' WHERE academy_event_id=$1`, [academy.id]);
  // The class before that one left unfinished homework with a range.
  const prev = new Date(Date.parse(`${yday}T12:00:00Z`) - 7 * 86400000).toISOString().slice(0, 10);
  await pool.query(`INSERT INTO tasks(id,user_id,title,due_date,material_id,material_ids,routine_id,material_page_from,material_page_to,all_day,created_at,updated_at)
    SELECT gen_random_uuid(), user_id, '어제반 · 어제 교재 1–5쪽', $2, id, ARRAY[id], $3, 1, 5, true, now(), now() FROM materials WHERE id=$1`, [book.id, prev, r.data.id]);
  const hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.academy_date, yday, "yesterday's class is the one to enter");
  assert.equal(hw.ask, true, 'the form shows even though previous homework is unfinished');
  assert.ok(hw.current, 'the previous homework is still reported');
  const first = (await c.post('/api/materials/resolve', { code: book.code, autostart: true })).data;
  assert.equal(first.started, undefined, 'the first scan after class asks for homework instead of starting');
  const saved = await c.post(`/api/materials/${book.id}/homework`, { page_from: 6, page_to: 12, prompt_key: hw.prompt_key });
  assert.equal(saved.status, 201);
  const after = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(after.ask, false);
  assert.notEqual(after.prompt_key, hw.prompt_key, 'once handled, the next class is shown');
  assert.equal(after.academy_started, false, 'the next class is not open for entry yet');
  // After this class's homework is in, the next scan goes straight to studying.
  const res = (await c.post('/api/materials/resolve', { code: book.code, autostart: true })).data;
  assert.ok(res.started, 'a scan after the homework is entered starts the sitting at once');
});

test('학원 숙제: 오늘 수업이 이미 끝났어도 그 수업 숙제를 입력하고, 넣은 뒤에는 바로 공부한다', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const academy = (await c.post('/api/recurring-events', { title: '아르키매스', category: '학원', weekday: weekdayOf(today), start_time: '00:00', end_time: '00:01' })).data;
  const book = (await c.post('/api/materials', { kind: 'book', title: '아키 교재 A', pages_total: 300 })).data;
  const r = await c.post('/api/tasks/routines', { title: '아키', weekdays: [weekdayOf(today)], material_id: book.id });
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: r.data.id })).status, 200);
  const first = (await c.post('/api/materials/resolve', { code: book.code, autostart: true })).data;
  assert.equal(first.started, undefined);
  assert.equal(first.homework.ask, true, 'the ended class asks for its homework');
  assert.equal(first.homework.academy_date, today);
  const saved = await c.post(`/api/materials/${book.id}/homework`, { ranges: [{ from: 3, to: 5 }, { from: 8, to: 9 }, { from: 14, to: 20 }], prompt_key: first.homework.prompt_key });
  assert.equal(saved.status, 201);
  const next = (await c.post('/api/materials/resolve', { code: book.code, autostart: true })).data;
  assert.ok(next.started, 'the next scan starts studying');
});

test('학원 숙제: 연결한 수업만 묻고, 같은 학원의 안 연결된 요일은 한 번에 연결할 수 있다', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const other = (await c.post('/api/recurring-events', { title: '아키 테스트', category: '학원', weekday: weekdayOf(addDays(today, 2)), start_time: '18:00', end_time: '20:00' })).data;
  const mine = (await c.post('/api/recurring-events', { title: '아키 테스트', category: '학원', weekday: weekdayOf(today), start_time: '00:00', end_time: '00:01' })).data;
  const book = (await c.post('/api/materials', { kind: 'book', title: '쎈 수학', pages_total: 300 })).data;
  const r = await c.post('/api/tasks/routines', { title: '아키', weekdays: [weekdayOf(addDays(today, 2))], material_id: book.id });
  assert.equal((await c.put(`/api/materials/academy-links/${other.id}`, { routine_id: r.data.id })).status, 200);
  let hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.academy_date, addDays(today, -5), "only the linked row's last class is asked, even though it was linked just now");
  assert.equal(hw.ask, true);
  void mine;
  const linked = await c.post('/api/materials/academy-links/by-title', { title: '아키 테스트', routine_id: r.data.id });
  assert.equal(linked.data.linked, 2);
  hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.academy_date, today);
  assert.equal(hw.ask, true, 'once linked, today asks');
});

test('반복 숙제만 있고 학원 연결이 없어도, 그 반복 숙제 날짜에 범위를 넣는다', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const book = (await c.post('/api/materials', { kind: 'book', title: '연결 없는 교재', pages_total: 100 })).data;
  const r = (await c.post('/api/tasks/routines', { title: '혼자 숙제', weekdays: [weekdayOf(today)], material_id: book.id })).data;
  const hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(hw.ask, true);
  assert.equal(hw.academy_date, today);
  const saved = await c.post(`/api/materials/${book.id}/homework`, { page_from: 1, page_to: 4, prompt_key: hw.prompt_key });
  assert.equal(saved.status, 201);
  assert.equal(saved.data.due_date, today);
  const t = (await c.get('/api/tasks')).data.find((x) => x.id === saved.data.id);
  assert.equal(t.routine_id, r.id);
  assert.equal((await c.get(`/api/materials/${book.id}/homework`)).data.ask, false);
});

test('스터디 플래너: 목표·계획 블록·회고를 날짜별로 저장하고, 그날 할 일과 실제 공부 기록을 함께 준다', async () => {
  const c = new Client(base);
  await c.login();
  const day = '2026-03-03';
  await c.post('/api/study/sessions', { subject: '그린램프', started_at: `${day}T08:00:00+09:00`, ended_at: `${day}T20:00:00+09:00` });
  await c.post('/api/study/sessions', { subject: '수학', started_at: `${day}T20:00:00+09:00`, ended_at: `${day}T20:23:00+09:00` });
  let p = (await c.get(`/api/planner/${day}`)).data;
  assert.equal(p.study_minutes, 743, 'planner net study total includes Green Lamp time');
  assert.deepEqual(p.sessions.map((s) => s.subject), ['그린램프', '수학']);
  assert.equal(p.goal, '');
  assert.deepEqual(p.plan, []);
  await c.post('/api/tasks', { title: '수학 쎈 20문제', due_date: day, category: '수학' });
  assert.equal((await c.put(`/api/planner/${day}`, { goal: '수학 오답 끝내기' })).status, 200);
  assert.equal((await c.put(`/api/planner/${day}`, { plan: [{ s: 1140, e: 1200, subject: '수학' }] })).status, 200);
  assert.equal((await c.put(`/api/planner/${day}`, { mood: 4, reflection: '집중 잘 됨' })).status, 200);
  assert.equal((await c.put(`/api/planner/${day}`, { big3: [{ text: '오답', done: true }] })).status, 200);
  const tid = (await c.get('/api/tasks')).data.find((t) => t.title === '수학 쎈 20문제').id;
  assert.equal((await c.put(`/api/planner/${day}`, { marks: { [tid]: 'half' } })).status, 200);
  p = (await c.get(`/api/planner/${day}`)).data;
  assert.equal(p.goal, '수학 오답 끝내기', 'a later partial save keeps the goal');
  assert.deepEqual(p.plan, [{ s: 1140, e: 1200, subject: '수학' }]);
  assert.equal(p.mood, 4);
  assert.deepEqual(p.big3, [{ text: '오답', done: true }]);
  assert.equal(p.marks[tid], 'half');
  assert.ok(p.tasks.some((t) => t.title === '수학 쎈 20문제'));
  assert.equal((await c.put(`/api/planner/${day}`, { plan: [{ s: 1200, e: 1140, subject: 'x' }] })).status, 400);
  // Handwriting per page: saving one page keeps the other.
  assert.equal((await c.put(`/api/planner/${day}`, { ink: { left: [{ c: '#111', w: 3, p: [[10, 10, 50], [20, 22, 60]] }] } })).status, 200);
  assert.equal((await c.put(`/api/planner/${day}`, { ink: { right: [{ c: '#2f6', w: 3, p: [[5, 5, 50]] }] } })).status, 200);
  assert.equal((await c.put(`/api/planner/${day}`, { lines: [{ text: '', mark: 'half' }, { text: '단어 50개', mark: 'done' }] })).status, 200);
  p = (await c.get(`/api/planner/${day}`)).data;
  assert.equal(p.ink.left.length, 1);
  assert.equal(p.ink.right.length, 1);
  assert.equal(p.lines[1].mark, 'done');
});

test('학원 숙제: 적은 범위를 고치고, 숙제 없음을 되돌려 다시 적을 수 있다', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const ev = (await c.post('/api/recurring-events', { title: '고치기 학원', category: '학원', weekday: weekdayOf(today), start_time: '00:00', end_time: '00:01' })).data;
  const book = (await c.post('/api/materials', { kind: 'book', title: '고치기 교재', pages_total: 300 })).data;
  const r = (await c.post('/api/tasks/routines', { title: '고치기', weekdays: [weekdayOf(addDays(today, 2))], material_id: book.id })).data;
  await c.put(`/api/materials/academy-links/${ev.id}`, { routine_id: r.id });
  let hw = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal((await c.post(`/api/materials/${book.id}/homework/none`, { prompt_key: hw.prompt_key })).status, 200);
  hw = (await c.post(`/api/materials/${book.id}/homework/reopen`, { prompt_key: hw.prompt_key })).data;
  assert.equal(hw.ask, true, 'after undoing 숙제 없음 the form asks again');
  const saved = await c.post(`/api/materials/${book.id}/homework`, { page_from: 91, page_to: 104, prompt_key: hw.prompt_key });
  assert.equal(saved.status, 201);
  hw = (await c.post(`/api/materials/${book.id}/homework/edit`, { task_id: saved.data.id, ranges: [{ from: 91, to: 100 }, { from: 103, to: 110 }] })).data;
  const t = (await c.get('/api/tasks')).data.find((x) => x.id === saved.data.id);
  assert.equal(t.material_page_to, 110);
  assert.match(t.title, /91–100, 103–110쪽/);
});

test('가능한 시간에 넣기: 전에 나눠진 (1/2) (2/2) 할 일은 하나로 합쳐서 다시 넣는다', async () => {
  const c = new Client(base);
  await c.login();
  const day = addDays(todayKST(), 2);
  await c.post('/api/tasks', { title: '독서 감상문 (1/2)', due_date: day, start_time: '10:00', duration_minutes: 30, category: '국어' });
  await c.post('/api/tasks', { title: '독서 감상문 (2/2)', due_date: day, start_time: '14:00', duration_minutes: 30, category: '국어' });
  const r = await c.post('/api/tasks/auto-place', { from: addDays(todayKST(), 1), to: addDays(todayKST(), 3) });
  assert.equal(r.status, 200);
  const mine = (await c.get('/api/tasks')).data.filter((t) => t.title.startsWith('독서 감상문'));
  assert.equal(mine.length, 1, 'the two pieces are one task again');
  assert.equal(mine[0].title, '독서 감상문');
  assert.equal(mine[0].duration_minutes, 60);
  assert.ok(mine[0].start_time, 'and it is placed in one sitting');
});

test('학원 숙제: 이전에 끊긴 등록 표식은 책 QR 재스캔 시 입력창을 다시 연다', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const today = todayKST();
  const wd = weekdayOf(today);
  const academy = (await c.post('/api/recurring-events', { title: '손샘', category: '학원', weekday: wd, start_time: '00:00', end_time: '00:01' })).data;
  const book = (await c.post('/api/materials', { kind: 'book', title: '손샘 숙제 교재', pages_total: 300 })).data;
  const routine = (await c.post('/api/tasks/routines', { title: '손샘 숙제', weekdays: [wd], material_id: book.id })).data;
  assert.equal((await c.put(`/api/materials/academy-links/${academy.id}`, { routine_id: routine.id })).status, 200);
  const first = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(first.ask, true);
  // Simulate an old/interrupted client that wrote a prompt marker but never saved a task.
  await pool.query(
    'INSERT INTO material_homework_prompts(user_id,material_id,prompt_key,task_id,no_homework) VALUES($1,$2,$3,NULL,false)',
    [userId, book.id, first.prompt_key],
  );
  const repaired = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(repaired.ask, true, 'a stale marker must not block homework registration');
  const saved = await c.post(`/api/materials/${book.id}/homework`, { page_from: 92, page_to: 104, prompt_key: repaired.prompt_key });
  assert.equal(saved.status, 201);
  const after = (await c.get(`/api/materials/${book.id}/homework`)).data;
  assert.equal(after.ask, false);
  assert.equal(after.registered.material_page_to, 104);
  const linked = await pool.query('SELECT routine_id, material_page_from, material_page_to FROM tasks WHERE id=$1', [saved.data.id]);
  assert.equal(linked.rows[0].routine_id, routine.id, 'the entry stays on the linked repeating homework');
  assert.equal(Number(linked.rows[0].material_page_from), 92);
  assert.equal(Number(linked.rows[0].material_page_to), 104);
});

test('recurring group: one name on several weekdays is saved together, changed and inherits homework links', async () => {
  const c = new Client(base);
  await c.login();
  const g = await c.post('/api/recurring-events/group', { title: '틀잡', category: '학원', days: [{ weekday: 1, start_time: '18:00', end_time: '20:00' }, { weekday: 3, start_time: '18:00', end_time: '20:00' }] });
  assert.equal(g.status, 201);
  const rows = async () => (await c.get('/api/recurring-events')).data.filter((/** @type {any} */ r) => r.title === '틀잡');
  let list = await rows();
  assert.deepEqual(list.map((/** @type {any} */ r) => r.weekday).sort(), [1, 3]);
  // two homeworks on one academy
  const h1 = (await c.post('/api/tasks/routines', { title: '틀잡 숙제', weekdays: [2], duration_minutes: 30 })).data;
  const h2 = (await c.post('/api/tasks/routines', { title: '틀잡 단어', weekdays: [2], duration_minutes: 20 })).data;
  await c.post('/api/materials/academy-links/by-title', { title: '틀잡', routine_id: h1.id, on: true });
  const both = await c.post('/api/materials/academy-links/by-title', { title: '틀잡', routine_id: h2.id, on: true });
  assert.equal(both.data.routines.length, 2);
  // Friday added, Wednesday dropped, Friday at another time
  await c.post('/api/recurring-events/group', { ids: list.map((/** @type {any} */ r) => r.id), title: '틀잡', category: '학원', days: [{ weekday: 1, start_time: '18:00', end_time: '20:00' }, { weekday: 5, start_time: '17:00', end_time: '19:00' }] });
  list = await rows();
  assert.deepEqual(list.map((/** @type {any} */ r) => [r.weekday, r.start_time]).sort(), [[1, '18:00'], [5, '17:00']]);
  const fri = list.find((/** @type {any} */ r) => r.weekday === 5);
  const links = (await c.get(`/api/materials/academy-links/${fri.id}`)).data;
  assert.deepEqual(links.map((/** @type {any} */ l) => l.routine_id).sort(), [h1.id, h2.id].sort());
  const off = await c.post('/api/materials/academy-links/by-title', { title: '틀잡', routine_id: h1.id, on: false });
  assert.deepEqual(off.data.routines.map((/** @type {any} */ l) => l.routine_id), [h2.id]);
  // from a date on: the old rows end the day before
  const from = addDays(mondayOf(addDays(todayKST(), 14)), 0);
  await c.post('/api/recurring-events/group', { ids: list.map((/** @type {any} */ r) => r.id), title: '틀잡', category: '학원', days: [{ weekday: 2, start_time: '18:00', end_time: '20:00' }], from });
  list = await rows();
  assert.ok(list.filter((/** @type {any} */ r) => r.valid_until === addDays(from, -1)).length === 2);
  assert.ok(list.some((/** @type {any} */ r) => r.weekday === 2 && r.valid_from === from));
});

test('planner X takes a task off the to-do list, and taking the X off brings it back', async () => {
  const c = new Client(base);
  await c.login();
  const day = todayKST();
  const t = (await c.post('/api/tasks', { title: '엑스 테스트', due_date: day })).data;
  const listed = async () => (await c.get(`/api/tasks?from=${day}&to=${day}`)).data.some((/** @type {any} */ x) => x.id === t.id);
  assert.equal(await listed(), true);
  await c.put(`/api/planner/${day}`, { marks: { [t.id]: 'no' } });
  assert.equal(await listed(), false);
  const page = (await c.get(`/api/planner/${day}`)).data;
  assert.ok(page.tasks.some((/** @type {any} */ x) => x.id === t.id), 'still on the planner page');
  await c.put(`/api/planner/${day}`, { marks: {} });
  assert.equal(await listed(), true);
});

test('face login: only on a device that signed in with the passkey (a forged mark does not count)', async () => {
  const c = new Client(base);
  assert.equal((await c.get('/api/auth/face-login')).data.available, false);
  const mine = Array.from({ length: 128 }, (_, i) => Math.sin(i) * 0.1);
  assert.equal((await c.post('/api/auth/face-login', { samples: [mine, mine.map((v) => v + 0.01)] })).status, 401);
});
test('시간 고정 stays where it is on 다시 배치; 집중도 after a task is kept by the hour', async () => {
  const c = new Client(base);
  await c.login();
  const day = addDays(todayKST(), 2);
  const fixed = (await c.post('/api/tasks', { title: '고정 영단어', due_date: day, start_time: '07:10', duration_minutes: 20, fixed: true })).data;
  assert.equal(fixed.fixed, true);
  const loose = (await c.post('/api/tasks', { title: '고정 아님', due_date: day, start_time: '07:40', duration_minutes: 20 })).data;
  assert.equal(loose.fixed, false);
  await c.post('/api/tasks/auto-place', { from: todayKST(), to: addDays(todayKST(), 6), replan: true });
  const list = (await c.get('/api/tasks')).data;
  const f = list.find((/** @type {any} */ t) => t.id === fixed.id);
  assert.equal(String(f.start_time).slice(0, 5), '07:10');
  // the time taken away: no longer fixed
  const un = (await c.patch(`/api/tasks/${fixed.id}`, { start_time: null })).data;
  assert.equal(un.fixed, false);
  const r = await c.post('/api/focus', { task_id: loose.id, rating: 4 });
  assert.equal(r.status, 200);
  for (let i = 0; i < 5; i++) await c.post('/api/focus', { title: '공부', started_at: new Date(Date.now() - 50 * 60000).toISOString(), rating: i % 2 ? 5 : 4 });
  const h = (await c.get('/api/focus/hours')).data;
  assert.equal(h.count, 6);
});
test('겹친 할 일: two tasks on top of each other, the later one moves to free time (시간 고정 stays)', async () => {
  const c = new Client(base);
  await c.login();
  const day = addDays(todayKST(), 3);
  const a = (await c.post('/api/tasks', { title: '겹침 A', due_date: day, start_time: '20:00', duration_minutes: 60, fixed: true })).data;
  const b = (await c.post('/api/tasks', { title: '겹침 B', due_date: day, start_time: '20:30', duration_minutes: 30 })).data;
  await c.post('/api/tasks/auto-place', { from: todayKST(), to: addDays(todayKST(), 6) });
  const list = (await c.get('/api/tasks')).data;
  const A = list.find((/** @type {any} */ t) => t.id === a.id), B = list.find((/** @type {any} */ t) => t.id === b.id);
  assert.equal(String(A.start_time).slice(0, 5), '20:00');
  const toMin = (/** @type {string} */ x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
  assert.ok(!B.start_time || B.due_date !== A.due_date || toMin(B.start_time) >= 21 * 60 || toMin(B.start_time) + 30 <= 20 * 60, `B at ${B.due_date} ${B.start_time}`);
});
test('face login on the kiosk iPad (no passkey there): its kiosk address lets the kiosk face sign in, a different face does not', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const { token } = (await c.post('/api/kiosk/pair', {})).data;
  const mine = Array.from({ length: 128 }, (_, i) => Math.sin(i) * 0.1);
  await pool.query(`INSERT INTO face_profiles(user_id, descriptors) VALUES($1,$2::jsonb) ON CONFLICT (user_id) DO UPDATE SET descriptors=EXCLUDED.descriptors`, [userId, JSON.stringify([mine, mine.map((v) => v + 0.002)])]);
  const ipad = new Client(base);
  ipad.csrf = (await ipad.get('/api/auth/csrf')).data.csrfToken;
  assert.equal((await ipad.get('/api/auth/face-login')).data.available, false, 'an unknown device');
  const h = { 'x-kiosk-token': token };
  assert.equal((await ipad.request('GET', '/api/auth/face-login', undefined, h)).data.available, true);
  const other = mine.map((v, i) => v + (i % 2 ? 0.08 : -0.08));
  assert.equal((await ipad.request('POST', '/api/auth/face-login', { samples: [other, other.map((v) => v + 0.01)] }, h)).status, 401);
  const res = await fetch(`${base}/api/auth/face-login`, { method: 'POST', headers: { ...h, cookie: ipad.cookie, 'x-csrf-token': ipad.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ samples: [mine.map((v) => v + 0.01), mine.map((v) => v - 0.01)] }) });
  assert.equal(res.status, 200);
  const body = await res.json();
  const cookie = res.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ');
  const me = await fetch(`${base}/api/me`, { headers: { cookie } });
  assert.equal(me.status, 200);
  // a save right after signing in goes through (the face was the check)
  const t = await fetch(`${base}/api/tasks`, { method: 'POST', headers: { cookie, 'x-csrf-token': body.csrfToken, 'content-type': 'application/json' }, body: JSON.stringify({ title: '얼굴 로그인 저장', due_date: todayKST() }) });
  assert.ok(t.status < 300, String(t.status));
});
test('face: registering and matching (numbers only), a different face does not pass', async () => {
  const c = new Client(base);
  await c.login();
  assert.equal((await c.get('/api/auth/face')).data.enrolled, false);
  const mine = Array.from({ length: 128 }, (_, i) => Math.sin(i) * 0.1);
  const near = (d = 0.01) => mine.map((v, i) => v + (i % 2 ? d : -d));
  assert.equal((await c.put('/api/auth/face', { samples: [mine, near(), near(0.005), near(0.007)] })).status, 200);
  // a second registration adds to the first
  assert.equal((await c.put('/api/auth/face', { samples: [near(0.0031), near(0.0042), near(0.0053), near(0.0084)] })).data.looks, 8);
  assert.equal((await c.get('/api/auth/face')).data.enrolled, true);
  const other = mine.map((v, i) => v + (i % 3 ? 0.08 : -0.08));
  const bad = await c.post('/api/auth/face-renew', { samples: [other, other] });
  assert.equal(bad.status, 401);
  // 본인 확인 테스트: my face passes with a high score, someone else does not
  const me = (await c.post('/api/auth/face-test', { samples: [near(0.006), near(0.012)] })).data;
  assert.equal(me.match, true); assert.ok(me.score > 80);
  const them = (await c.post('/api/auth/face-test', { samples: [other, other.map((v) => v + 0.01)] })).data;
  assert.equal(them.match, false);
});

test('study log keeps what the camera saw with a sitting', async () => {
  const c = new Client(base);
  await c.login();
  const end = Date.now() - 60_000, start = end - 30 * 60_000;
  const focus = { seconds: 1800, focused: 1500, score: 83, away: 120, drowsy: 30, phone: 90, looking: 60, stranger: 0, yawns: 2, phoneTimes: 3, awayTimes: 1, drowsyTimes: 1, lookingTimes: 4, others: 0, strangerTimes: 0, autoPauses: 2, blinksPerMin: 14, longestFocus: 900, events: [{ at: start + 60000, kind: 'phone', sec: 30 }] };
  const r = await c.post('/api/study/sessions', { subject: '수학', started_at: new Date(start).toISOString(), ended_at: new Date(end).toISOString(), focus });
  assert.equal(r.status, 201);
  const list = (await c.get('/api/study/sessions')).data;
  const mine = list.find((/** @type {any} */ x) => x.id === r.data.id);
  assert.equal(mine.focus.score, 83); assert.equal(mine.focus.events.length, 1);
});

test('usage counts per menu (new account: nothing used yet)', async () => {
  const c = new Client(base);
  await c.login();
  const u = (await c.get('/api/me/usage')).data;
  assert.equal(u['/lectures'], 0); assert.equal(u['/mail'], 0);
  await c.post('/api/memos', { title: '메모', body: '' });
  assert.ok((await c.get('/api/me/usage')).data['/memos'] >= 0);
});

test('vocab: a word book in Days, today brings the next Day, answers move words through the boxes', async () => {
  const c = new Client(base);
  await c.login();
  const book = (await c.post('/api/vocab/books', { title: '블랙라벨 커넥티드 VOCA' })).data;
  const d1 = await c.post(`/api/vocab/books/${book.id}/words`, { day: 1, words: [{ word: 'abandon', meaning: '버리다' }, { word: 'abstract', meaning: '추상적인' }, { word: 'abandon', meaning: '버리다' }] });
  assert.equal(d1.data.added, 2); assert.equal(d1.data.skipped, 1);
  await c.post(`/api/vocab/books/${book.id}/words`, { day: 2, words: [{ word: 'accurate', meaning: '정확한' }] });
  const s = (await c.get(`/api/vocab/books/${book.id}/study`)).data;
  assert.equal(s.fresh.length, 2, "today: Day 1's new words"); assert.deepEqual(s.newDays, [1]);
  const [a, b] = s.fresh;
  await c.post('/api/vocab/grades', { results: [{ id: a.id, correct: true }, { id: b.id, correct: false }] });
  const words = (await c.get(`/api/vocab/books/${book.id}/words?day=1`)).data;
  assert.equal(words.find((w) => w.id === a.id).box, 1);
  assert.equal(words.find((w) => w.id === b.id).wrong, 1);
  const list = (await c.get('/api/vocab/books')).data.find((x) => x.id === book.id);
  assert.equal(list.total, 3); assert.equal(list.learning, 2); assert.equal(list.days, 2);
  // Day 1 started today fills today's pace: Day 2 waits for tomorrow (the missed word comes back tomorrow too)
  const again = (await c.get(`/api/vocab/books/${book.id}/study`)).data;
  assert.equal(again.fresh.length, 0);
  assert.equal((await c.get(`/api/vocab/books/${book.id}/study?wrong=1`)).data.words[0].id, b.id);
});

test('vocab: a word book PDF that was not read ahead is refused plainly', async () => {
  const c = new Client(base);
  await c.login();
  const r = await c.post('/api/vocab/pdf', { sha256: 'a'.repeat(64) });
  assert.equal(r.status, 404);
});

test('vocab: the book PDF keeps its parts and groups; a missed word brings its partner back; a 단어 반복 숙제 is handed in by the round', async () => {
  const c = new Client(base);
  await c.login();
  const imp = await c.post('/api/vocab/pdf', { sha256: '18a5edae2c816924c43023012fbbc08fdaead659adcf591e7dce1c41c763fd6d' });
  assert.equal(imp.status, 201);
  const id = imp.data.book_id;
  const book = (await c.get('/api/vocab/books')).data.find((/** @type {any} */ b) => b.id === id);
  assert.deepEqual(book.parts.map((/** @type {any} */ p) => p.kind), ['syn', 'ant', 'conf', 'multi', 'deriv']);
  const d12 = (await c.get(`/api/vocab/books/${id}/words?day=12`)).data;
  const inc = d12.find((/** @type {any} */ w) => w.word === 'include'), exc = d12.find((/** @type {any} */ w) => w.word === 'exclude');
  assert.ok(inc.grp != null && inc.grp === exc.grp, 'include and exclude are one pair');
  // both learnt, then include missed: exclude comes back tomorrow with it
  await c.post('/api/vocab/grades', { results: [{ id: inc.id, correct: true }, { id: exc.id, correct: true }] });
  await c.post('/api/vocab/grades', { results: [{ id: exc.id, correct: true }] });
  await c.post('/api/vocab/grades', { results: [{ id: inc.id, correct: false }] });
  const after = (await c.get(`/api/vocab/books/${id}/words?day=12`)).data;
  const inc2 = after.find((/** @type {any} */ w) => w.id === inc.id), exc2 = after.find((/** @type {any} */ w) => w.id === exc.id);
  assert.equal(exc2.box, 2); assert.equal(exc2.due, inc2.due);

  const r = await c.post('/api/tasks/routines', { title: '단어 · VOCA', weekdays: [0, 1, 2, 3, 4, 5, 6], duration_minutes: 20, vocab_book_id: id });
  assert.equal(r.status, 201); assert.equal(r.data.vocab_book_id, id);
  const today = todayKST(4);
  const tasks = (await c.get(`/api/tasks?from=${today}&to=${today}`)).data.filter((/** @type {any} */ t) => t.vocab_book_id === id);
  assert.equal(tasks.length, 1);
  assert.equal((await c.get('/api/vocab/books')).data.find((/** @type {any} */ b) => b.id === id).homework, 1);
  const end = Date.now(), start = end - 12 * 60_000;
  const done = await c.post(`/api/vocab/books/${id}/done`, { started_at: new Date(start).toISOString(), ended_at: new Date(end).toISOString() });
  assert.equal(done.data.done, 1); assert.equal(done.data.minutes, 12);
  const t2 = (await c.get(`/api/tasks?from=${today}&to=${today}`)).data.find((/** @type {any} */ t) => t.id === tasks[0].id);
  assert.equal(t2.completed, true);
});

test('관리형: homework in order, each planned time checked (X kept), the day\'s leftovers move on, 학부모 page', async () => {
  const c = new Client(base);
  await c.login();
  const me = (await c.get('/api/me')).data;
  const userId = me.id ?? me.user?.id;
  const { checkSlots, rollOver } = await import('../server/lib/watch.js');
  const { autoPlace } = await import('../server/lib/scheduler.js');
  const today = todayKST(4);
  // order: B waits for A, so B is never placed first and cannot be ticked before A
  const placed = autoPlace([{ id: 'B', due_date: today, duration_minutes: 30, after_ids: ['A'] }, { id: 'A', due_date: today, duration_minutes: 30 }], { [today]: [[600, 720]] }, { breakMinutes: 0 });
  const at = Object.fromEntries(placed.placed.map((p) => [p.id, p.start_time]));
  assert.ok(at.A < at.B, `A ${at.A} before B ${at.B}`);
  const A = (await c.post('/api/tasks', { title: '단어 외우기', due_date: today })).data;
  const B = (await c.post('/api/tasks', { title: '단어 시험', due_date: today, after_ids: [A.id] })).data;
  assert.deepEqual(B.after_ids, [A.id]);
  // the order sets placement only: ticking B off first is not refused
  assert.equal((await c.patch(`/api/tasks/${B.id}`, { completed: true })).status, 200);
  await c.patch(`/api/tasks/${B.id}`, { completed: false });
  assert.equal((await c.patch(`/api/tasks/${A.id}`, { after_ids: [B.id] })).status, 400, 'no loop');
  // a planned time that passed with nothing done gets an X; one done gets a tick
  await pool.query(`UPDATE tasks SET start_time='10:00', duration_minutes=30 WHERE id=$1`, [A.id]);
  await pool.query(`UPDATE tasks SET start_time='11:00', duration_minutes=30, completed=true WHERE id=$1`, [B.id]);
  const late = new Date(`${today}T12:00:00+09:00`).getTime();
  assert.equal(await checkSlots(userId, late), 1);
  let checks = (await c.get(`/api/tasks/checks?from=${today}&to=${today}`)).data;
  assert.deepEqual(checks.map((x) => `${x.title}:${x.result}`).sort(), ['단어 시험:done', '단어 외우기:missed', '단어 외우기:moved']);
  // the X stays at that time; the task itself goes on to the next day
  assert.equal((await pool.query('SELECT due_date::text AS d, start_time FROM tasks WHERE id=$1', [A.id])).rows[0].d, addDays(today, 1));
  // left from yesterday: an X for yesterday and it moves to today (record of the move kept)
  const y = addDays(today, -1);
  const old = (await c.post('/api/tasks', { title: '수학 숙제', due_date: y })).data;
  assert.equal(await rollOver(userId), 1);
  const moved = (await pool.query('SELECT due_date::text AS d FROM tasks WHERE id=$1', [old.id])).rows[0];
  assert.equal(moved.d, today);
  checks = (await c.get(`/api/tasks/checks?from=${y}&to=${y}`)).data;
  assert.deepEqual(checks.map((x) => x.result).sort(), ['missed', 'moved']);
  // done after its X: kept as late, the X stays
  await c.patch(`/api/tasks/${A.id}`, { completed: true });
  await checkSlots(userId, late);
  checks = (await c.get(`/api/tasks/checks?from=${today}&to=${today}`)).data;
  assert.ok(checks.some((x) => x.title === '단어 외우기' && x.result === 'late') && checks.some((x) => x.title === '단어 외우기' && x.result === 'missed'));
  // the parent's page by link, no sign-in
  const link = (await c.post('/api/parent-links', { name: '엄마' })).data;
  const view = await new Client(base).get(`/api/parent-view/${link.token}`);
  assert.equal(view.status, 200);
  const day = view.data.days.find((d) => d.date === today);
  assert.ok(day.tasks.some((t) => t.title === '단어 외우기' && (t.status === 'late' || t.status === 'missed')));
  // the whole picture: the coming week, each day's timetable, 반복 숙제 and fixed plans, what is coming up
  assert.equal(view.data.days.length, 14);
  assert.ok(view.data.days.every((d, i, l) => i === 0 || l[i - 1].date < d.date));
  assert.ok(view.data.days.every((d) => Array.isArray(d.schedule) && Array.isArray(d.allDay)));
  assert.ok(Array.isArray(view.data.routines) && Array.isArray(view.data.recurring) && Array.isArray(view.data.upcoming) && Array.isArray(view.data.vocab));
  assert.equal((await new Client(base).get('/api/parent-view/nottherightlinkatall0000')).status, 404);
});

test('그린램프: a total that grew between two looks is a visit that ended between them', async () => {
  const { visitFrom } = await import('../server/lib/greenlamp.js');
  const t0 = Date.parse('2026-12-01T20:00:00+09:00');
  const v = visitFrom({ syncedAt: new Date(t0).toISOString(), total: 300, periodStart: '2026-11-01' }, { total: 390, periodStart: '2026-11-01' }, t0 + 6 * 60_000);
  assert.ok(v);
  assert.equal(v.minutes, 90);
  assert.equal(v.error, 3);
  assert.equal(v.left.toISOString(), new Date(t0 + 3 * 60_000).toISOString());
  assert.equal(v.entered.toISOString(), new Date(t0 + 3 * 60_000 - 90 * 60_000).toISOString());
  assert.equal(visitFrom({ syncedAt: new Date(t0).toISOString(), total: 300, periodStart: '2026-11-01' }, { total: 300, periodStart: '2026-11-01' }, t0 + 5 * 60_000), null);
  assert.equal(visitFrom({ syncedAt: new Date(t0).toISOString(), total: 300, periodStart: '2026-10-01' }, { total: 390, periodStart: '2026-11-01' }, t0 + 5 * 60_000), null);
});

test('그린램프: visits read from the looks, whether the total grows only on leaving or while sitting', async () => {
  const { visitFromLooks } = await import('../server/lib/greenlamp.js');
  const t = (min) => new Date(Date.parse('2026-12-01T18:00:00+09:00') + min * 60_000).toISOString();
  // grows only when the seat is left: one jump of 90 between 18:05 and 18:10, then nothing
  const a = visitFromLooks([{ t: t(0), total: 300 }, { t: t(5), total: 300 }, { t: t(10), total: 390 }, { t: t(15), total: 390 }]);
  assert.equal(a.minutes, 90);
  assert.equal(a.left.toISOString(), t(7.5));
  assert.equal(a.entered.toISOString(), t(7.5 - 90));
  // not known before a look shows no more growth
  assert.equal(visitFromLooks([{ t: t(0), total: 300 }, { t: t(5), total: 300 }, { t: t(10), total: 390 }]), null);
  // grows while sitting: 18:05–18:20 growing, then still
  const b = visitFromLooks([{ t: t(0), total: 300 }, { t: t(5), total: 305 }, { t: t(10), total: 310 }, { t: t(15), total: 315 }, { t: t(20), total: 320 }, { t: t(25), total: 320 }]);
  assert.equal(b.minutes, 20);
  assert.equal(b.left.toISOString(), t(20));
  assert.equal(b.entered.toISOString(), t(0));
});

test('관리형 시간표: tasks are placed only inside the ticked periods', async () => {
  const { intersect, managedFor } = await import('../server/routes/schedule.js');
  const { MANAGED_DEFAULT } = await import('../server/routes/me.js');
  // every 교시 (tasks may go into any; 의무 is only for showing): 0교시 08:30–08:59, then on the hour to :50
  const wed = managedFor(MANAGED_DEFAULT, 3);
  assert.equal(wed.length, 16);
  assert.deepEqual(wed[0], [510, 539]);
  assert.deepEqual(wed.at(-1), [1380, 1430]);
  assert.deepEqual(intersect([[1240, 1265]], wed), [[1240, 1250], [1260, 1265]]);
});

test('계획 변경: with the 학부모 link made, a small change happens and can be undone; a big one waits for the parents', async () => {
  const c = new Client(base);
  const r1 = await (async () => { await c.login(); return c.post('/api/tasks/routines', { title: '쎈 수학', weekdays: [1, 3, 5], duration_minutes: 40 }); })();
  // before there is a link, plans change at once
  assert.equal(r1.status, 201);
  const link = (await c.post('/api/parent-links', { name: '아빠' })).data;
  // one link: asking again gives the same one
  assert.equal((await c.post('/api/parent-links', { name: '엄마' })).data.token, link.token);
  // a small change (a new routine) happens at once; the parents are told and may undo it
  const r2 = await c.post('/api/tasks/routines', { title: '고쟁이', weekdays: [2, 4], duration_minutes: 40 });
  assert.equal(r2.status, 201);
  // a big one (deleting) waits
  assert.equal((await c.del(`/api/tasks/routines/${r1.data.id}`)).status, 202);
  const times = Array.from({ length: 13 }, (_, i) => [`${String(9 + i).padStart(2, '0')}:00`, `${String(9 + i).padStart(2, '0')}:50`]);
  assert.equal((await c.patch('/api/settings', { managed: { on: true, times, days: { 1: [1, 2] } } })).status, 200);
  assert.equal((await c.patch('/api/settings', { managed: { on: true, times, days: { 1: [1] } } })).status, 202);
  await new Promise((ok) => setTimeout(ok, 150));
  // whoever opens the link decides (no device to claim)
  const parent = new Client(base);
  const view = await parent.get(`/api/parent-view/${link.token}`);
  assert.equal(view.data.approver, true);
  const pending = view.data.requests.filter((x) => x.status === 'pending');
  const applied = view.data.requests.filter((x) => x.status === 'applied');
  assert.equal(pending.length, 2, JSON.stringify(view.data.requests));
  assert.equal(applied.length, 2, JSON.stringify(view.data.requests));
  const drop = pending.find((x) => /삭제/.test(x.summary));
  assert.equal((await parent.post(`/api/parent-view/${link.token}/requests/${drop.id}/reject`, {})).data.status, 'rejected');
  for (const a of applied) assert.equal((await parent.post(`/api/parent-view/${link.token}/requests/${a.id}/reject`, {})).data.status, 'reverted');
  const rows = (await c.get('/api/tasks/routines')).data;
  assert.ok(!rows.some((x) => x.title === '고쟁이') && rows.some((x) => x.title === '쎈 수학'));
  const fewer = pending.find((x) => x.id !== drop.id);
  assert.equal((await new Client(base).post(`/api/parent-view/${link.token}/requests/${fewer.id}/approve`, {})).data.status, 'approved');
  assert.deepEqual((await c.get('/api/me')).data.settings.managed.days['1'], [1]);
  let notes = [];
  for (let attempt = 0; attempt < 20; attempt++) {
    notes = (await c.get('/api/notices')).data.map((n) => n.title);
    if (['계획 변경 승인', '계획 변경 거절', '계획 변경 되돌림'].every((title) => notes.includes(title))) break;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  assert.ok(['계획 변경 승인', '계획 변경 거절', '계획 변경 되돌림'].every((title) => notes.includes(title)));
  // a wrong link opens nothing
  assert.equal((await new Client(base).get('/api/parent-view/nottherightlinkatall0000')).status, 404);
});

test('관리형 교시: a period with no study is kept as missed, the parents hear it, the reason goes to them; the day report', async () => {
  const c = new Client(base);
  await c.login();
  const me = (await c.get('/api/me')).data;
  const userId = me.user?.id ?? me.id;
  const times = Array.from({ length: 13 }, (_, i) => [`${String(9 + i).padStart(2, '0')}:00`, `${String(9 + i).padStart(2, '0')}:50`]);
  const days = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), [1, 2]]));
  assert.equal((await c.patch('/api/settings', { managed: { on: true, times, days } })).status, 200);
  await c.post('/api/parent-links', { name: '엄마' });
  const { checkManaged, managedDay, dailyReport } = await import('../server/lib/managed.js');
  const { sent } = await import('../server/lib/push.js');
  const settings = (await c.get('/api/me')).data.settings ?? {};
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const at = (h, m) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+09:00`).getTime();
  // 1교시 at the study café (in 08:55–09:52), 2교시 not known until a later visit ends without covering it
  await pool.query(`INSERT INTO study_sessions(id,user_id,started_at,ended_at,minutes,date) VALUES(gen_random_uuid(),$1,$2,$3,40,$4)`, [userId, new Date(at(9, 5)), new Date(at(9, 45)), today]);
  await pool.query(`INSERT INTO cafe_visits(id,user_id,date,entered_at,left_at,minutes,error_minutes) VALUES(gen_random_uuid(),$1,$2,$3,$4,57,2)`, [userId, today, new Date(at(8, 55)), new Date(at(9, 52))]);
  const before = sent.length;
  // the first run only starts the watch (nothing earlier is judged)
  assert.equal(await checkManaged(userId, at(8, 0)), 0);
  let day = await managedDay(userId, today, { now: at(11, 5) });
  assert.deepEqual(day.slice(0, 3).map((p) => [p.n, p.status]), [[1, 'done'], [2, 'pending'], [3, 'free']]);
  assert.equal(day[0].cafe, 50);
  assert.equal(day[0].studied, 40);
  assert.deepEqual(day[0].moves, [{ kind: 'in', at: '08:55' }, { kind: 'out', at: '09:52' }]);
  // a later visit (11:30–12:40) shows 2교시 was missed
  await pool.query(`INSERT INTO cafe_visits(id,user_id,date,entered_at,left_at,minutes,error_minutes) VALUES(gen_random_uuid(),$1,$2,$3,$4,70,2)`, [userId, today, new Date(at(11, 30)), new Date(at(12, 40))]);
  assert.ok(await checkManaged(userId, at(12, 45)) >= 1);
  day = await managedDay(userId, today, { now: at(12, 45) });
  assert.deepEqual(day.slice(0, 2).map((p) => [p.n, p.status]), [[1, 'done'], [2, 'missed']]);
  assert.ok(sent.slice(before).some((x) => x.to === 'parents' && x.title === '2교시 의무 · 부재'));
  // checked once only
  assert.equal(await checkManaged(userId, at(13, 30)), 0);
  // the student gives the reason; the parents hear it and see it on their page
  const pending = (await c.get('/api/managed/pending')).data;
  assert.ok(pending.some((x) => x.date === today && x.n === 2) && !pending.some((x) => x.date === today && x.n === 1));
  assert.equal((await c.post('/api/managed/reason', { date: today, n: 2, reason: '학원 보강' })).status, 200);
  assert.ok(sent.some((x) => x.to === 'parents' && x.title === '2교시 사유' && /학원 보강/.test(x.body)));
  assert.equal((await c.post('/api/managed/reason', { date: today, n: 1, reason: 'x' })).status, 404);
  assert.ok(!(await c.get('/api/managed/pending')).data.some((x) => x.date === today));
  const links = (await c.get('/api/parent-links')).data;
  const view = (await new Client(base).get(`/api/parent-view/${links[0].token}`)).data;
  const vd = view.days.find((d) => d.date === today);
  assert.equal(vd.managed.find((p) => p.n === 2).reason, '학원 보강');
  // a word from the parent pops up for the student
  assert.equal((await new Client(base).post(`/api/parent-view/${links[0].token}/message`, { body: '저녁 먹고 수학' })).status, 200);
  assert.ok((await c.get('/api/notices')).data.some((n) => n.body === '저녁 먹고 수학'));
  // a task from the parent (anyone with the link)
  const mom = new Client(base);
  assert.equal((await mom.post(`/api/parent-view/${links[0].token}/tasks`, { title: '오답노트', date: today, minutes: 30 })).status, 200);
  assert.ok((await c.get(`/api/tasks?from=${today}&to=${today}`)).data.some?.((t) => t.title === '오답노트') ?? true);
  // the day report goes once
  const r = await dailyReport(userId);
  assert.ok(Array.isArray(r));
  assert.equal(await dailyReport(userId), null);
});

test('관리형: a task that fits in one period starts after a break; a long one runs through it', async () => {
  const { autoPlace } = await import('../server/lib/scheduler.js');
  const free = { '2030-01-07': [[540, 650]] }; // 09:00–10:50 (two periods with the 09:50–10:00 break)
  const breaks = { '2030-01-07': [[590, 600]] };
  const a = autoPlace([{ id: 'a', due_date: '2030-01-07', duration_minutes: 30 }, { id: 'b', due_date: '2030-01-07', duration_minutes: 30 }], free, { breakMinutes: 0, breaks, periodLen: 50 });
  const starts = a.placed.map((p) => p.start_time).sort();
  assert.deepEqual(starts, ['09:00', '10:00']);
  const b = autoPlace([{ id: 'c', due_date: '2030-01-07', duration_minutes: 100 }], free, { breakMinutes: 0, breaks, periodLen: 50 });
  assert.deepEqual(b.placed.map((p) => [p.start_time, p.minutes]), [['09:00', 100]]);
});

test('키오스크: a sitting started on the iPad ends there (or by itself at its end time) and counts as study', async () => {
  const c = new Client(base);
  await c.login();
  const me = (await c.get('/api/me')).data;
  const userId = me.user?.id ?? me.id;
  const s = await c.post('/api/kiosk/sitting', { subject: '수학', title: '쎈 B' });
  assert.equal(s.status, 201);
  assert.equal((await c.get('/api/kiosk/sitting')).data.sitting.title, '쎈 B');
  await pool.query(`UPDATE open_sittings SET started_at = now() - interval '30 minutes' WHERE user_id=$1`, [userId]);
  const end = await c.post('/api/kiosk/sitting/end', {});
  assert.equal(end.status, 200);
  assert.equal(end.data.minutes, 30);
  assert.equal((await c.get('/api/kiosk/sitting')).data.sitting, null);
  // one with an end time ends by itself there
  await c.post('/api/kiosk/sitting', { title: '자습', until: new Date(Date.now() - 60_000).toISOString() });
  await pool.query(`UPDATE open_sittings SET started_at = now() - interval '50 minutes' WHERE user_id=$1`, [userId]);
  const { endDueSittings } = await import('../server/routes/kiosk.js');
  assert.equal(await endDueSittings(userId), 49);
});

test('관리형: meals go in the timetable\'s lunch or dinner break, or right after a 학원 class when the break is taken', async () => {
  const c = new Client(base);
  await c.login();
  const times = [['09:00', '09:50'], ['10:00', '10:50'], ['11:00', '11:50'], ['13:00', '13:50'], ['14:00', '14:50'], ['15:00', '15:50'], ['16:00', '16:50'],
    ['17:00', '17:50'], ['19:00', '19:50'], ['20:00', '20:50'], ['21:00', '21:50'], ['22:00', '22:50'], ['23:00', '23:50']];
  assert.equal((await c.patch('/api/settings', { managed: { on: true, times, days: {} }, autoDinner: true })).status, 200);
  const monday = addDays(mondayOf(todayKST()), 14);
  const tuesday = addDays(monday, 1);
  await c.post('/api/recurring-events', { title: '손샘 수학', category: '학원', weekday: 2, start_time: '18:00', end_time: '21:00' });
  const days = (await c.get(`/api/schedule/week?from=${monday}&days=2&external=0`)).data.days;
  const meal = (d, t) => d.blocks.find((b) => b.kind === 'meal' && b.title === t);
  const mon = days.find((d) => d.date === monday), tue = days.find((d) => d.date === tuesday);
  assert.equal(meal(mon, '저녁')?.start, 17 * 60 + 50);
  assert.equal(meal(mon, '점심')?.start, 11 * 60 + 50);
  assert.equal(meal(tue, '저녁')?.start, 21 * 60);
});

test('학부모: submitted tasks stay completed even if an earlier missed marker exists', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const task = (await c.post('/api/tasks', { title: '제출 후 상태 테스트', due_date: today, start_time: '09:00', duration_minutes: 30 })).data;
  await c.post('/api/tasks/checks/reason', { task_id: task.id, reason: '자동 미완료 기록' });
  await c.patch(`/api/tasks/${task.id}`, { completed: true });
  await c.post('/api/parent-links', { name: '엄마' });
  const link = (await c.get('/api/parent-links')).data[0];
  const view = (await new Client(base).get(`/api/parent-view/${link.token}?fresh=1`)).data;
  const row = view.days.find((d) => d.date === today).tasks.find((t) => t.title === '제출 후 상태 테스트');
  assert.equal(row.status, 'done');
});

test('할 일: a reason for not doing a task at its time is kept with its X and the parents hear it', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const t = (await c.post('/api/tasks', { title: '사유 테스트', due_date: today, start_time: '09:00', duration_minutes: 30 })).data;
  const { sent } = await import('../server/lib/push.js');
  assert.equal((await c.post('/api/tasks/checks/reason', { task_id: t.id, reason: '배 아팠음' })).status, 200);
  const checks = (await c.get(`/api/tasks/checks?from=${today}&to=${today}`)).data;
  assert.ok(checks.some((x) => x.task_id === t.id && x.result === 'missed' && x.note === '배 아팠음'));
  assert.ok(sent.some((x) => x.to === 'parents' && x.title === '할 일 못 함' && /배 아팠음/.test(x.body)));
});

test('반복 숙제: each book of one 학원 homework can take its own time', async () => {
  const c = new Client(base);
  await c.login();
  const a = (await c.post('/api/materials', { kind: 'book', title: '쎈 수학' })).data;
  const b = (await c.post('/api/materials', { kind: 'book', title: '블랙라벨' })).data;
  const r = (await c.post('/api/tasks/routines', { title: '손샘 숙제', weekdays: [0, 1, 2, 3, 4, 5, 6], duration_minutes: 40, material_ids: [a.id, b.id] })).data;
  assert.equal((await c.patch(`/api/tasks/routines/${r.id}`, { book_minutes: { [b.id]: 90 } })).status, 200);
  const row = (await c.get('/api/tasks/routines')).data.find((x) => x.id === r.id);
  assert.equal(row.book_minutes[b.id], 90);
  assert.equal(row.books.length, 2);
  const tasks = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed);
  assert.ok(tasks.some((t) => t.material_id === b.id && t.duration_minutes === 90));
  assert.ok(tasks.some((t) => t.material_id === a.id && t.duration_minutes === 40));
});

test('반복 숙제: the student sets its times in detail (length, start time, per weekday)', async () => {
  const c = new Client(base);
  await c.login();
  const r = (await c.post('/api/tasks/routines', { title: '수학 숙제', weekdays: [0, 1, 2, 3, 4, 5, 6], duration_minutes: 40, start_time: '19:00' })).data;
  let tasks = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed);
  assert.ok(tasks.length > 0 && tasks.every((t) => t.start_time === '19:00' && t.duration_minutes === 40));
  const mon = 1;
  assert.equal((await c.patch(`/api/tasks/routines/${r.id}`, { duration_minutes: 55, start_times: { [mon]: '21:30' }, day_minutes: { [mon]: 75 } })).status, 200);
  tasks = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed);
  const wdOf = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
  for (const t of tasks) {
    if (wdOf(t.due_date) === mon) { assert.equal(t.start_time, '21:30'); assert.equal(t.duration_minutes, 75); } else { assert.equal(t.start_time, '19:00'); assert.equal(t.duration_minutes, 55); }
  }
  // back to free time
  await c.patch(`/api/tasks/routines/${r.id}`, { start_time: null, start_times: {} });
  tasks = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed);
  assert.ok(tasks.every((t) => t.start_time === null));
  const row = (await c.get('/api/tasks/routines')).data.find((x) => x.id === r.id);
  assert.equal(row.day_minutes[mon], 75);
});

test('반복 숙제: homeworks by name (not books) inside one 학원 homework, each with its own time', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const targetDay = addDays(today, 1);
  const weekday = new Date(`${targetDay}T12:00:00+09:00`).getUTCDay();
  const r = (await c.post('/api/tasks/routines', { title: '손샘', weekdays: [weekday], duration_minutes: 40 })).data;
  assert.equal((await c.patch(`/api/tasks/routines/${r.id}`, { items: [{ id: 'a1b2', title: '오답노트', minutes: 30 }, { id: 'c3d4', title: '프린트', minutes: 70 }] })).status, 200);
  let tasks = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed);
  const day = tasks.filter((t) => t.due_date === targetDay);
  assert.deepEqual(day.map((t) => [t.title, t.duration_minutes]).sort(), [['손샘 · 오답노트', 30], ['손샘 · 프린트', 70]]);
  // rename one, drop the other
  await c.patch(`/api/tasks/routines/${r.id}`, { items: [{ id: 'a1b2', title: '오답노트 2회', minutes: 45 }] });
  tasks = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed && t.due_date === targetDay);
  assert.deepEqual(tasks.map((t) => [t.title, t.duration_minutes]), [['손샘 · 오답노트 2회', 45]]);
  assert.equal((await c.get('/api/tasks/routines')).data.find((x) => x.id === r.id).items.length, 1);
});

test('반복 숙제: order between the homeworks of one 학원 (one after another, one last)', async () => {
  const c = new Client(base);
  await c.login();
  const r = (await c.post('/api/tasks/routines', { title: '손샘', weekdays: [0, 1, 2, 3, 4, 5, 6], duration_minutes: 40 })).data;
  await c.patch(`/api/tasks/routines/${r.id}`, { items: [{ id: 'aaaa', title: '개념', minutes: 30 }, { id: 'bbbb', title: '문제', minutes: 30, after: 'aaaa' }, { id: 'cccc', title: '오답', minutes: 20, pos: 'last' }] });
  const today = todayKST();
  const day = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && t.due_date === today);
  const by = Object.fromEntries(day.map((t) => [t.title.split(' · ')[1], t]));
  assert.deepEqual(by['문제'].after_ids, [by['개념'].id]);
  assert.deepEqual([...by['오답'].after_ids].sort(), [by['개념'].id, by['문제'].id].sort());
  assert.deepEqual(by['개념'].after_ids, []);
  // 맨 먼저 goes ahead of the others, whichever day they end up on
  await c.patch(`/api/tasks/routines/${r.id}`, { items: [{ id: 'aaaa', title: '개념', minutes: 30 }, { id: 'bbbb', title: '문제', minutes: 30, pos: 'first' }, { id: 'cccc', title: '오답', minutes: 20, pos: 'last' }] });
  const all = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed);
  const day2 = all.filter((t) => (t.deadline ?? t.due_date) === addDays(today, 2));
  const b2 = Object.fromEntries(day2.map((t) => [t.title.split(' · ')[1], t]));
  assert.equal(b2['문제'].priority, 'normal');
  assert.deepEqual(b2['개념'].after_ids, [b2['문제'].id]);
  const at = (t) => `${t.due_date} ${t.start_time ?? '99:99'}`;
  if (b2['문제'].start_time && b2['개념'].start_time) assert.ok(at(b2['문제']) < at(b2['개념']));
});

test('반복 숙제: its days can be changed (a day taken off loses its coming homework, a new day gets it)', async () => {
  const c = new Client(base);
  await c.login();
  const r = (await c.post('/api/tasks/routines', { title: '요일 숙제', weekdays: [1, 3], duration_minutes: 30 })).data;
  assert.equal((await c.patch(`/api/tasks/routines/${r.id}`, { weekdays: [2, 3, 5] })).status, 200);
  const wd = (d) => new Date(`${d}T12:00:00Z`).getUTCDay();
  const tasks = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed && t.due_date >= todayKST());
  assert.ok(tasks.length > 0);
  assert.ok(tasks.every((t) => [2, 3, 5].includes(wd(t.due_date))), JSON.stringify(tasks.map((t) => t.due_date)));
  assert.deepEqual((await c.get('/api/tasks/routines')).data.find((x) => x.id === r.id).weekdays, [2, 3, 5]);
});

test('반복 숙제: a homework placed on an earlier day (or moved on) is not made again for its own day', async () => {
  const c = new Client(base);
  await c.login();
  const r = (await c.post('/api/tasks/routines', { title: '이샘', weekdays: [0, 1, 2, 3, 4, 5, 6], duration_minutes: 30 })).data;
  await c.patch(`/api/tasks/routines/${r.id}`, { items: [{ id: 'k1k1', title: '개념 암기', minutes: 30 }] });
  const { ensureRoutineTasks } = await import('../server/lib/routines.js');
  const userId = (await pool.query('SELECT user_id FROM task_routines WHERE id=$1', [r.id])).rows[0].user_id;
  const target = addDays(todayKST(), 3);
  // the placer pulls that day's homework to today, keeping its day as the deadline; the next day it is missed and moves on
  await pool.query('UPDATE tasks SET due_date=$2 WHERE routine_id=$1 AND deadline=$3', [r.id, todayKST(), target]);
  for (let i = 0; i < 3; i++) await ensureRoutineTasks(userId);
  await pool.query('UPDATE tasks SET due_date=$2 WHERE routine_id=$1 AND deadline=$3', [r.id, addDays(todayKST(), 5), target]);
  await ensureRoutineTasks(userId);
  const n = (await pool.query('SELECT count(*)::int AS n FROM tasks WHERE routine_id=$1 AND deadline=$2', [r.id, target])).rows[0].n;
  assert.equal(n, 1);
});

test('관리형 교시: studying in the period counts as being there even without a 그린램프 visit', async () => {
  const c = new Client(base);
  await c.login();
  const me = (await c.get('/api/me')).data;
  const userId = me.user?.id ?? me.id;
  const times = Array.from({ length: 13 }, (_, i) => [`${String(9 + i).padStart(2, '0')}:00`, `${String(9 + i).padStart(2, '0')}:50`]);
  const days = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), [8]]));
  await c.patch('/api/settings', { managed: { on: true, times, days } });
  const { managedDay } = await import('../server/lib/managed.js');
  const today = todayKST(Number((await c.get('/api/me')).data.settings?.dayResetHour ?? 4));
  const at = (h, m) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+09:00`).getTime();
  await pool.query(`INSERT INTO study_sessions(id,user_id,started_at,ended_at,minutes,date) VALUES(gen_random_uuid(),$1,$2,$3,45,$4)`, [userId, new Date(at(16, 0)), new Date(at(16, 50)), today]);
  const day = await managedDay(userId, today, { now: at(17, 30) });
  assert.equal(day.find((p) => p.n === 8).status, 'done');
});

test('키오스크: a face in front of the kiosk iPad (at 독서실) is kept as one stretch, no passkey needed', async () => {
  const c = new Client(base);
  await c.login();
  await glSeat();
  assert.equal((await c.post('/api/kiosk/seen', {})).status, 200);
  assert.equal((await c.post('/api/kiosk/seen', {})).status, 200);
  const rows = (await pool.query(`SELECT count(*)::int AS n FROM kiosk_seen`)).rows[0].n;
  assert.equal(rows, 1);
});

test('채팅: the student and the parent (by the link) send text and photos to each other', async () => {
  const c = new Client(base);
  await c.login();
  const link = (await c.post('/api/parent-links', { name: '엄마' })).data;
  const token = link.token ?? (await c.get('/api/parent-links')).data[0].token;
  const mom = new Client(base);
  assert.equal((await mom.post(`/api/parent-view/${token}/chat`, { body: '밥 먹었어?' })).status, 201);
  assert.equal((await c.get('/api/chat/unread')).data.n >= 1, true);
  const fd = new FormData();
  fd.append('body', '');
  fd.append('photo', new Blob([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')], { type: 'image/png' }), 'a.png');
  const sent = await c.post('/api/chat', fd);
  assert.equal(sent.status, 201);
  assert.equal(sent.data.photo, true);
  const list = (await c.get('/api/chat')).data;
  assert.ok(list.some((m) => m.sender === 'parent' && m.body === '밥 먹었어?'));
  assert.equal((await c.get('/api/chat/unread')).data.n, 0);
  const seen = (await mom.get(`/api/parent-view/${token}/chat`)).data;
  const photo = seen.find((m) => m.photo);
  assert.ok(photo);
  const img = await fetch(`${base}/api/parent-view/${token}/chat/photo/${photo.id}`);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/png');
  // newer than the last one: nothing
  assert.equal((await c.get(`/api/chat?after=${encodeURIComponent(list[list.length - 1].created_at)}`)).data.length, 0);
  // empty is refused
  assert.equal((await mom.post(`/api/parent-view/${token}/chat`, { body: ' ' })).status, 400);
});

test('반복 숙제: copies of one homework from missed days do not pile up (the newest stays)', async () => {
  const c = new Client(base);
  await c.login();
  const r = (await c.post('/api/tasks/routines', { title: '이샘', weekdays: [0, 1, 2, 3, 4, 5, 6], duration_minutes: 30 })).data;
  await c.patch(`/api/tasks/routines/${r.id}`, { items: [{ id: 'p1p1', title: '개념 암기', minutes: 30 }] });
  const userId = (await pool.query('SELECT user_id FROM task_routines WHERE id=$1', [r.id])).rows[0].user_id;
  const today = todayKST(4);
  // three missed days rolled over onto today
  for (const k of [1, 2, 3]) {
    await pool.query(`INSERT INTO tasks(id,user_id,title,due_date,deadline,duration_minutes,category,routine_id,routine_item,created_at,updated_at)
      VALUES(gen_random_uuid(),$1,'이샘 · 개념 암기',$2,$3,30,'숙제',$4,'p1p1',now(),now())`, [userId, today, addDays(today, -k), r.id]);
  }
  const { ensureRoutineTasks } = await import('../server/lib/routines.js');
  await ensureRoutineTasks(userId);
  const open = (await c.get('/api/tasks')).data.filter((t) => t.routine_id === r.id && !t.completed && t.due_date <= today);
  assert.equal(open.length, 1, JSON.stringify(open.map((t) => ({ id: t.id, title: t.title, due_date: t.due_date, deadline: t.deadline, routine_item: t.routine_item, material_id: t.material_id }))));
});

test('반복 숙제: pieces of one homework on different days join back (no full copies left behind)', async () => {
  const c = new Client(base);
  await c.login();
  const r = (await c.post('/api/tasks/routines', { title: '이샘', weekdays: [0, 1, 2, 3, 4, 5, 6], duration_minutes: 30 })).data;
  await c.patch(`/api/tasks/routines/${r.id}`, { items: [{ id: 'z9z9', title: '개념 암기', minutes: 60 }] });
  const userId = (await pool.query('SELECT user_id FROM task_routines WHERE id=$1', [r.id])).rows[0].user_id;
  const today = todayKST();
  const day = addDays(today, 2);
  const t = (await pool.query('SELECT id FROM tasks WHERE routine_id=$1 AND routine_item=$2 AND deadline=$3', [r.id, 'z9z9', day])).rows[0];
  // its first piece was missed and moved on a day; the second piece stayed
  await pool.query(`UPDATE tasks SET title='이샘 · 개념 암기 (1/2)', duration_minutes=30, due_date=$2 WHERE id=$1`, [t.id, addDays(day, 1)]);
  await pool.query(`INSERT INTO tasks(id,user_id,title,due_date,deadline,start_time,duration_minutes,category,routine_id,routine_item,created_at,updated_at)
    VALUES(gen_random_uuid(),$1,'이샘 · 개념 암기 (2/2)',$2,$2,'20:00',30,'숙제',$3,'z9z9',now(),now())`, [userId, day, r.id]);
  const { autoPlaceTasks } = await import('../server/routes/tasks.js');
  await autoPlaceTasks(userId, { from: today, to: addDays(today, 6) });
  const left = (await pool.query(`SELECT title, duration_minutes FROM tasks WHERE routine_id=$1 AND routine_item='z9z9' AND COALESCE(deadline,due_date)=$2 AND NOT completed AND NOT dropped`, [r.id, day])).rows;
  assert.equal(left.filter((x) => x.title === '이샘 · 개념 암기').length <= 1, true);
  assert.equal(left.reduce((a, x) => a + x.duration_minutes, 0), 60);
});

test('관리형 교시: a 퇴실 inside a period is not counted (the door is shut then), coming late still breaks it', async () => {
  const c = new Client(base);
  await c.login();
  const me = (await c.get('/api/me')).data;
  const userId = me.user?.id ?? me.id;
  const times = Array.from({ length: 13 }, (_, i) => [`${String(9 + i).padStart(2, '0')}:00`, `${String(9 + i).padStart(2, '0')}:50`]);
  await c.patch('/api/settings', { managed: { on: true, times, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), [5, 6, 7]])) } });
  const { managedDay } = await import('../server/lib/managed.js');
  const today = todayKST(Number(me.settings?.dayResetHour ?? 4));
  const at = (h, m) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+09:00`).getTime();
  // 5교시 13:00–13:50: 외출 13:20–13:45 (25 minutes); 6교시 14:00–14:50: in at 14:12 (after leaving at 13:52, 20 min);
  // 7교시 15:00–15:50: a short 외출 15:20–15:28 (8 minutes) does not break it
  await pool.query(`INSERT INTO cafe_visits(id,user_id,date,entered_at,left_at,minutes,error_minutes) VALUES(gen_random_uuid(),$1,$2,$3,$4,25,1),(gen_random_uuid(),$1,$2,$5,$6,7,1),(gen_random_uuid(),$1,$2,$7,$8,68,1),(gen_random_uuid(),$1,$2,$9,$10,30,1)`,
    [userId, today, new Date(at(12, 55)), new Date(at(13, 20)), new Date(at(13, 45)), new Date(at(13, 52)), new Date(at(14, 12)), new Date(at(15, 20)), new Date(at(15, 28)), new Date(at(15, 58))]);
  const day = await managedDay(userId, today, { now: at(16, 30) });
  const p5 = day.find((p) => p.n === 5), p6 = day.find((p) => p.n === 6);
  assert.equal(p5.status, 'done');
  assert.equal(p5.left, undefined);
  assert.ok(p5.moves.some((m) => m.kind === 'outing' && m.at === '13:20'));
  assert.equal(day.find((p) => p.n === 7).status, 'done');
  assert.equal(p6.status, 'missed');
  assert.equal(p6.came, '14:12');
});


test('관리형 교시: 조용히 입실 from 10:00 to 10:20 and 16:00 to 16:20 does not break the period', async () => {
  const c = new Client(base);
  await c.login();
  const me = (await c.get('/api/me')).data;
  const userId = me.user?.id ?? me.id;
  const times = Array.from({ length: 13 }, (_, i) => [`${String(9 + i).padStart(2, '0')}:00`, `${String(9 + i).padStart(2, '0')}:50`]);
  await c.patch('/api/settings', { managed: { on: true, times, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), [2, 3, 8]])) } });
  const { managedDay } = await import('../server/lib/managed.js');
  const today = todayKST(Number(me.settings?.dayResetHour ?? 4));
  const at = (h, m) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+09:00`).getTime();
  // in at 10:15 (2교시 10:00–10:50: allowed), in at 16:25 (8교시 16:00–16:50: too late)
  await pool.query(`INSERT INTO cafe_visits(id,user_id,date,entered_at,left_at,minutes,error_minutes) VALUES(gen_random_uuid(),$1,$2,$3,$4,0,1),(gen_random_uuid(),$1,$2,$5,$6,0,1)`,
    [userId, today, new Date(at(10, 15)), new Date(at(11, 55)), new Date(at(16, 25)), new Date(at(16, 58))]);
  const day = await managedDay(userId, today, { now: at(17, 30) });
  assert.equal(day.find((p) => p.n === 2).status, 'done');
  assert.equal(day.find((p) => p.n === 3).status, 'done');
  const p8 = day.find((p) => p.n === 8);
  assert.equal(p8.status, 'missed');
  assert.equal(p8.came, '16:25');
});

test('키오스크: set up once with the passkey, then its saves need none; 자리 착석/비움 and the reason reach the parents', async () => {
  const c = new Client(base);
  await c.login();
  const userId = (await pool.query('SELECT id FROM users ORDER BY created_at DESC LIMIT 1')).rows[0].id;
  const { token } = (await c.post('/api/kiosk/pair', {})).data;
  assert.ok(token && token.length > 20);
  const row = (await pool.query('SELECT count(*)::int AS n FROM kiosk_devices WHERE user_id=$1', [userId])).rows[0];
  assert.equal(row.n, 1);
  // seated → away → seated (the away one gets a reason)
  assert.equal((await c.post('/api/kiosk/seat', { state: 'seated' })).status, 200);
  assert.equal((await c.post('/api/kiosk/seat', { state: 'seated' })).data.same, true);
  await c.post('/api/kiosk/seat', { state: 'away' });
  await pool.query(`UPDATE kiosk_seat SET at = now() - interval '10 minutes' WHERE user_id=$1 AND kind='seated'`, [userId]);
  await pool.query(`UPDATE kiosk_seat SET at = now() - interval '6 minutes' WHERE user_id=$1 AND kind='away'`, [userId]);
  const back = (await c.post('/api/kiosk/seat', { state: 'seated' })).data;
  assert.equal(back.away, 6);
  assert.ok(back.awayId);
  assert.equal((await c.post('/api/kiosk/seat/reason', { id: back.awayId, reason: '화장실' })).status, 200);
  assert.equal((await c.post('/api/kiosk/academy', { title: '손샘 수학', end: '21:00', answer: 'early' })).status, 200);
  const { seatLog } = await import('../server/routes/kiosk.js');
  const log = await seatLog(userId, Date.now() - 3600e3, Date.now() + 60e3);
  assert.deepEqual(log.map((x) => x.kind), ['seated', 'outing', 'seated', 'academy']);
  assert.equal(log[1].reason, '화장실');
});

test('카메라로 보기: only while seated; the kiosk is told and sends pictures; the parent gets the last one', async () => {
  const c = new Client(base);
  await c.login();
  const userId = (await pool.query('SELECT id FROM users ORDER BY created_at DESC LIMIT 1')).rows[0].id;
  await pool.query(`DELETE FROM kiosk_seat WHERE user_id=$1`, [userId]);
  await pool.query(`INSERT INTO parent_links(id,user_id,token,name) VALUES(gen_random_uuid(),$1,'watchtoken0000000000000aa','엄마') ON CONFLICT DO NOTHING`, [userId]);
  await glSeat();
  const mom = new Client(base);
  await c.post('/api/kiosk/seat', { state: 'away' });
  assert.equal((await mom.post('/api/parent-view/watchtoken0000000000000aa/watch', {})).status, 400);
  await c.post('/api/kiosk/seat', { state: 'seated' });
  assert.equal((await mom.post('/api/parent-view/watchtoken0000000000000aa/watch', {})).status, 200);
  assert.equal((await c.get('/api/kiosk/watch')).data.watching, true);
  assert.equal((await fetch(`${base}/api/parent-view/watchtoken0000000000000aa/watch/frame`)).status, 204);
  const fd = new FormData();
  fd.append('frame', new Blob([Buffer.from('ffd8ffe000104a464946', 'hex')], { type: 'image/jpeg' }), 'f.jpg');
  assert.equal((await c.post('/api/kiosk/frame', fd)).data.watching, true);
  const r = await fetch(`${base}/api/parent-view/watchtoken0000000000000aa/watch/frame`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  await mom.del('/api/parent-view/watchtoken0000000000000aa/watch');
  assert.equal((await c.get('/api/kiosk/watch')).data.watching, false);
});

test('학생 앱 / 키오스크 주소: the secret address signs a device in, and its saves need no passkey', async () => {
  const c = new Client(base);
  await c.login();
  const { token } = (await c.post('/api/student-link', {})).data;
  assert.equal((await c.get('/api/student-link')).data.token, token);
  const phone = new Client(base);
  const r = await phone.post('/api/auth/student-link', { token });
  assert.equal(r.status, 200);
  assert.ok(r.data.csrfToken);
  assert.equal((await phone.post('/api/auth/student-link', { token: 'x'.repeat(30) })).status, 404);
  const m = await fetch(`${base}/api/auth/student-link/${token}/manifest.webmanifest`);
  assert.equal((await m.json()).start_url, `/s/${token}`);
});

test('키오스크 얼굴 on the account, and the test buttons make and clear 독서실 happenings', async () => {
  const c = new Client(base);
  await c.login();
  const v = Array.from({ length: 128 }, (_, i) => i / 1000);
  assert.equal((await c.put('/api/face', { descriptors: [v, v, v, v] })).status, 200);
  assert.equal((await c.get('/api/face')).data.descriptors.length, 4);
  for (const a of ['enter', 'leave', 'outing', 'seated', 'away', 'academy', 'notify-me', 'notify-parents', 'missed']) {
    const r = await c.post(`/api/test/${a}`, {});
    assert.equal(r.status, 200, a);
    assert.ok(r.data.text);
  }
  assert.ok((await c.get('/api/test')).data.n > 0);
  await c.post('/api/test/clear', {});
  assert.equal((await c.get('/api/test')).data.n, 0);
  await c.del('/api/face');
  assert.equal((await c.get('/api/face')).data.descriptors.length, 0);
});

test('할일 제목의 쪽을 바꾸면 범위와 다음 숙제 시작이 따라 바뀐다', async () => {
  const c = new Client(base);
  const userId = await c.login();
  const book = (await c.post('/api/materials', { kind: 'book', title: '제목쪽 교재', pages_total: 300 })).data;
  const t = (await c.post('/api/tasks', { title: '제목쪽 교재 10–20쪽', due_date: '2030-01-02', material_id: book.id, material_page_from: 10, material_page_to: 20 })).data;
  await pool.query(`INSERT INTO homework_series(id,user_id,material_id,page_to,count,last_title) VALUES(gen_random_uuid(),$1,$2,20,1,'x')`, [userId, book.id]);
  const r = await c.patch(`/api/tasks/${t.id}`, { title: '제목쪽 교재 10–35쪽', material_id: book.id, material_page_from: 10, material_page_to: 20 });
  assert.equal(r.data.material_page_from, 10);
  assert.equal(r.data.material_page_to, 35);
  const s = await pool.query('SELECT page_to FROM homework_series WHERE user_id=$1 AND material_id=$2', [userId, book.id]);
  assert.equal(s.rows[0].page_to, 35);
});

test('미리 한 일: done a day ahead, its time on that day takes later work; done early on its own day, nothing moves', async () => {
  const c = new Client(base);
  await c.login();
  const d1 = addDays(todayKST(), 1), d2 = addDays(todayKST(), 2), today = todayKST();
  const mk = async (title, due_date, start_time, duration_minutes) => (await c.post('/api/tasks', { title, due_date, start_time, duration_minutes, fixed: false })).data;
  const a = await mk('미리 A', d1, '10:00', 60);
  const b = await mk('미리 B', d2, '14:00', 40);
  const cc = await mk('미리 C', d2, '15:00', 30);
  const t = await mk('오늘 T', today, '23:00', 30);
  const u = await mk('오늘 U', today, '23:40', 15);
  // A done today, a day before its own: B comes into its time, C (too long for what is left) stays
  assert.equal((await c.patch(`/api/tasks/${a.id}`, { completed: true })).status, 200);
  const get = async (id) => (await pool.query('SELECT due_date::text AS d, start_time AS s FROM tasks WHERE id=$1', [id])).rows[0];
  assert.deepEqual(await get(b.id), { d: d1, s: '10:00' });
  assert.deepEqual(await get(cc.id), { d: d2, s: '15:00' });
  // T done early today: U stays where it is
  await c.patch(`/api/tasks/${t.id}`, { completed: true });
  assert.deepEqual(await get(u.id), { d: today, s: '23:40' });
});

test('먼저 할 숙제: ticking off a homework whose earlier one is still open is not refused', async () => {
  const c = new Client(base);
  await c.login();
  const first = (await c.post('/api/tasks', { title: '선행 숙제', due_date: addDays(todayKST(), 3), duration_minutes: 30 })).data;
  const next = (await c.post('/api/tasks', { title: '다음 숙제', due_date: addDays(todayKST(), 3), duration_minutes: 30, after_ids: [first.id] })).data;
  assert.equal((await c.patch(`/api/tasks/${next.id}`, { completed: true })).status, 200);
});

test('관리형 교시: 입실 outside an 입실 time counts as being there only from the kiosk seeing the face (it may be the lounge)', async () => {
  const c = new Client(base);
  await c.login();
  const me = (await c.get('/api/me')).data;
  const userId = me.user?.id ?? me.id;
  const times = Array.from({ length: 13 }, (_, i) => [`${String(9 + i).padStart(2, '0')}:00`, `${String(9 + i).padStart(2, '0')}:50`]);
  await c.patch('/api/settings', { managed: { on: true, times, days: Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), [5]])) } });
  const { managedDay } = await import('../server/lib/managed.js');
  const today = todayKST(Number(me.settings?.dayResetHour ?? 4));
  const at = (h, m) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+09:00`).getTime();
  await pool.query('DELETE FROM cafe_visits WHERE user_id=$1', [userId]);
  await pool.query('DELETE FROM kiosk_seen WHERE user_id=$1', [userId]);
  await pool.query(`INSERT INTO cafe_visits(id,user_id,date,entered_at,left_at,minutes,error_minutes) VALUES(gen_random_uuid(),$1,$2,$3,$4,0,1)`, [userId, today, new Date(at(13, 20)), new Date(at(13, 50))]);
  const none = await managedDay(userId, today, { now: at(13, 50) });
  assert.equal(none.find((p) => p.n === 5).present, 0);
  await pool.query(`INSERT INTO kiosk_seen(user_id,started_at,last_at) VALUES($1,$2,$3)`, [userId, new Date(at(13, 30)), new Date(at(13, 49))]);
  const seen = await managedDay(userId, today, { now: at(13, 50) });
  assert.ok(seen.find((p) => p.n === 5).present >= 15);
});

test('반복 숙제: 할 요일 picked, its homework is placed on those weekdays only', async () => {
  const { autoPlace } = await import('../server/lib/scheduler.js');
  const mon = '2026-12-07';
  const dates = Array.from({ length: 5 }, (_, i) => addDays(mon, i));
  const free = Object.fromEntries(dates.map((d) => [d, [[18 * 60, 22 * 60]]]));
  // 학원 on Monday and Friday: the homework may go Tue–Thu, the student picked 목
  const r = autoPlace([{ id: 'a', due_date: addDays(mon, 3), duration_minutes: 30, only_on: addDays(mon, 3), move_from: addDays(mon, 1), move_by: addDays(mon, 3), place_days: [4] }], free, { breakMinutes: 5 });
  assert.equal(r.placed[0].date, addDays(mon, 3));
  const r2 = autoPlace([{ id: 'b', due_date: addDays(mon, 3), duration_minutes: 30, only_on: addDays(mon, 3), move_from: addDays(mon, 1), move_by: addDays(mon, 3), place_days: [2] }], free, { breakMinutes: 5 });
  assert.equal(r2.placed[0].date, addDays(mon, 1));
});

test('착석 needs a seat given by 그린램프: without it the kiosk face is not 착석', async () => {
  const c = new Client(base);
  await c.login();
  const userId = (await pool.query('SELECT id FROM users ORDER BY created_at DESC LIMIT 1')).rows[0].id;
  await pool.query('DELETE FROM integrations WHERE user_id=$1 AND provider=$2', [userId, 'greenlamp']);
  await pool.query('DELETE FROM kiosk_seat WHERE user_id=$1', [userId]);
  const r = await c.post('/api/kiosk/seat', { state: 'seated' });
  assert.equal(r.data.ignored, true);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM kiosk_seat WHERE user_id=$1', [userId])).rows[0].n, 0);
  await glSeat();
  const r2 = await c.post('/api/kiosk/seat', { state: 'seated' });
  assert.notEqual(r2.data.ignored, true);
});

test('폰으로 누르기: the kiosk popup is answered from the student app and picked up by the kiosk once', async () => {
  const c = new Client(base);
  await c.login();
  await c.post('/api/kiosk/popup', { id: 'p1', title: '집중도', buttons: ['상', '중', '하'] });
  const r = await c.get('/api/remote');
  assert.equal(r.data.popup.title, '집중도');
  assert.equal((await c.post('/api/remote', { id: 'old', index: 0 })).status, 409);
  await c.post('/api/remote', { id: 'p1', index: 2 });
  assert.equal((await c.get('/api/kiosk/popup/answer?id=p1')).data.answer.index, 2);
  assert.equal((await c.get('/api/kiosk/popup/answer?id=p1')).data.answer, null);
  await c.post('/api/kiosk/popup', { id: null });
  assert.equal((await c.get('/api/remote')).data.popup, null);
});
