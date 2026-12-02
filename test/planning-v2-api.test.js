// @ts-check
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client, pool, resetDatabase, startServer } from './helpers.js';
import { todayKST, addDays } from '../server/lib/dates.js';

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

test('Planning V2 endpoints create and read isolated tasks, homework ranges and schedule', async () => {
  const c = new Client(base);
  await c.login();
  const date = addDays(todayKST(), 3);

  const task = await c.post('/api/planning-v2/tasks', {
    title: 'V2 수학 숙제', planned_date: date, start_time: '18:00', duration_minutes: 45,
  });
  assert.equal(task.status, 201);
  assert.equal(task.data.status, 'todo');
  const changed = await c.patch('/api/planning-v2/tasks/' + task.data.id + '/status', {
    status: 'completed', reason: '테스트 완료',
  });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.status, 'completed');
  assert.ok(changed.data.completed_at);

  const academyOccurrence = await c.post('/api/planning-v2/schedule/occurrences', {
    occurrence_key: 'homework-academy:' + date, title: '손샘', category: 'academy', local_date: date,
    start_time: '17:00', end_time: '18:30',
  });
  assert.equal(academyOccurrence.status, 201);
  const homework = await c.post('/api/planning-v2/homework', {
    title: '전국연합 영어', academy_occurrence_id: academyOccurrence.data.id,
    assigned_on: todayKST(), due_on: addDays(date, -1),
    items: [{ title: '1회', range_kind: 'pages', range_from: '81', range_to: '90', ranges: [
        { kind: 'pages', from: '81', to: '85', unit: '쪽' },
        { kind: 'pages', from: '90', to: '92', unit: '쪽' },
        { kind: 'questions', values: ['1', '3', '7', '12'], unit: '번' },
      ] },
      { title: '2회', range_kind: 'pages', range_from: '91', range_to: '100' }],
  });
  assert.equal(homework.status, 201);
  assert.equal(homework.data.items.length, 2);
  assert.equal(homework.data.items[0].range_from, '81');
  const linkedTaskPayload = {
    title: '전국연합 영어 1회', origin: 'homework', origin_ref: homework.data.id,
    homework_item_id: homework.data.items[0].id,
  };
  const linkedTaskHeaders = { 'Idempotency-Key': 'homework-item-task:' + homework.data.items[0].id };
  const linkedTask = await c.request('POST', '/api/planning-v2/tasks', linkedTaskPayload, linkedTaskHeaders);
  const linkedTaskRetry = await c.request('POST', '/api/planning-v2/tasks', linkedTaskPayload, linkedTaskHeaders);
  assert.equal(linkedTask.status, 200, 'the homework item already created its one task row');
  assert.equal(linkedTask.data.homework_item_id, homework.data.items[0].id);
  assert.equal(linkedTaskRetry.data.id, linkedTask.data.id);
  const assignmentWindow = { from: addDays(todayKST(), 1), to: addDays(date, -1) };
  const preview = await c.post('/api/planning-v2/assignment/preview', assignmentWindow);
  assert.equal(preview.status, 200);
  assert.equal(preview.data.placements.length, 2);
  const applied = await c.post('/api/planning-v2/assignment/apply', assignmentWindow);
  assert.equal(applied.status, 200);
  assert.equal(applied.data.applied.length, 2);
  const secondPreview = await c.post('/api/planning-v2/assignment/preview', assignmentWindow);
  assert.equal(secondPreview.data.placements.length, 0, 'assigned tasks are not duplicated or moved on retry');
  const partial = await c.patch('/api/planning-v2/homework-items/' + homework.data.items[0].id + '/progress', {
    completed_ranges: [0, 2],
  });
  assert.equal(partial.status, 200);
  assert.equal(partial.data.item.completed_at, null);
  assert.deepEqual(partial.data.item.completed_ranges, [0, 2]);
  const firstDone = await c.patch('/api/planning-v2/homework-items/' + homework.data.items[0].id + '/progress', {
    completed_ranges: [0, 1, 2],
  });
  assert.ok(firstDone.data.item.completed_at);
  const secondDone = await c.patch('/api/planning-v2/homework-items/' + homework.data.items[1].id + '/progress', { completed: true });
  assert.equal(secondDone.data.assignmentStatus, 'completed');
  assert.equal(homework.data.items[0].ranges.length, 3);
  assert.equal(homework.data.items[0].duration_minutes, 30);
  assert.deepEqual(homework.data.items[0].ranges[2].values, ['1', '3', '7', '12']);

  const rule = await c.post('/api/planning-v2/schedule/rules', {
    title: '손샘', category: 'academy', start_time: '17:00', end_time: '18:30',
    recurrence: { weekdays: [2] },
  });
  assert.equal(rule.status, 201);
  const homeworkRule = await c.post('/api/planning-v2/homework-rules', {
    title: '손샘 영어 숙제', academy_schedule_rule_id: rule.data.id,
    items: [{ title: '전국연합 영어', duration_minutes: 40, range_kind: 'pages' }],
  });
  assert.equal(homeworkRule.status, 201);
  assert.equal(homeworkRule.data.items.length, 1);
  assert.deepEqual(homeworkRule.data.weekdays, []);
  const taskRule = await c.post('/api/planning-v2/task-recurrence-rules', {
    title: '매일 복습', weekdays: [1,2,3,4,5], duration_minutes: 20,
  });
  assert.equal(taskRule.status, 201);
  const occurrence = await c.post('/api/planning-v2/schedule/occurrences', {
    occurrence_key: 'academy:' + rule.data.id + ':' + date, rule_id: rule.data.id,
    title: '손샘', category: 'academy', local_date: date, start_time: '17:00', end_time: '18:30',
  });
  assert.equal(occurrence.status, 201);
  const duplicate = await c.post('/api/planning-v2/schedule/occurrences', {
    occurrence_key: 'academy:' + rule.data.id + ':' + date, rule_id: rule.data.id,
    title: '손샘 변경', category: 'academy', local_date: date, start_time: '17:00', end_time: '18:30',
  });
  assert.equal(duplicate.status, 201);
  assert.equal(duplicate.data.title, '손샘', 'duplicate occurrence keys do not overwrite user data');

  const overview = await c.get('/api/planning-v2/overview?from=' + todayKST() + '&to=' + date + '&include_rules=true');
  assert.equal(overview.status, 200);
  assert.equal(overview.data.tasks.length, 3);
  assert.equal(overview.data.tasks.filter(x=>x.origin==='homework').length, 2);
  assert.equal(overview.data.homework.length, 1);
  assert.equal(overview.data.homework[0].items.length, 2);
  assert.equal(overview.data.homework[0].items[0].ranges.length, 3);
  assert.equal(overview.data.occurrences.length, 2);
  assert.equal(overview.data.homeworkRules.length, 1);
  assert.equal(overview.data.taskRecurrenceRules.length, 1);
});

test('Planning V2 rejects cross-user task changes and invalid time ranges', async () => {
  const owner = new Client(base);
  await owner.login();
  const task = await owner.post('/api/planning-v2/tasks', { title: '개인 할 일' });
  assert.equal(task.status, 201);

  const other = new Client(base);
  await other.login();
  const denied = await other.patch('/api/planning-v2/tasks/' + task.data.id + '/status', { status: 'completed' });
  assert.equal(denied.status, 404);

  const invalid = await owner.post('/api/planning-v2/schedule/rules', {
    title: '시간 오류', category: 'academy', start_time: '18:00', end_time: '17:00',
  });
  assert.equal(invalid.status, 400);
});


test('Planning V2 scan homework and generated tasks are idempotent on retries', async () => {
  const c = new Client(base);
  await c.login();
  const academyDate = addDays(todayKST(), 4);
  const academy = await c.post('/api/planning-v2/schedule/occurrences', {
    occurrence_key: 'scan-academy:' + academyDate, title: '영어 학원', category: 'academy',
    local_date: academyDate, start_time: '17:00', end_time: '18:00',
  });
  const payload = {
    title: 'QR 숙제 등록', source: 'scan', academy_occurrence_id: academy.data.id,
    assigned_on: todayKST(), due_on: addDays(academyDate, -1),
    items: [{ title: '교재', range_kind: 'pages', range_from: '20', range_to: '30' }],
  };
  const headers = { 'Idempotency-Key': 'scan-session:material-001:2026-12-02' };
  const first = await c.request('POST', '/api/planning-v2/homework', payload, headers);
  const retry = await c.request('POST', '/api/planning-v2/homework', payload, headers);
  assert.equal(first.status, 201);
  assert.equal(retry.status, 201);
  assert.equal(retry.data.id, first.data.id);
  assert.equal(retry.data.items.length, 1);

  const taskPayload = { title: '숙제에서 생성', origin: 'homework' };
  const taskHeaders = { 'Idempotency-Key': 'homework-task:assignment-001' };
  const task1 = await c.request('POST', '/api/planning-v2/tasks', taskPayload, taskHeaders);
  const task2 = await c.request('POST', '/api/planning-v2/tasks', taskPayload, taskHeaders);
  assert.equal(task1.status, 201);
  assert.equal(task2.status, 200, 'an idempotent retry returns the existing task');
  assert.equal(task2.data.id, task1.data.id);
});


test('recurring homework and personal task rules do not require weekday selection', async () => {
  const c = new Client(base);
  await c.login();
  const academyRule = await c.post('/api/planning-v2/schedule/rules', {
    title: '연결 학원', category: 'academy', start_time: '17:00', end_time: '18:00',
  });
  const homeworkRule = await c.post('/api/planning-v2/homework-rules', {
    title: '학원 연결 반복 숙제', academy_schedule_rule_id: academyRule.data.id,
    items: [{ title: '영어 교재', duration_minutes: 50, range_kind: 'pages', range_from: '10', range_to: '20', ranges: [
       { kind: 'pages', from: '10', to: '15', unit: '쪽' },
       { kind: 'pages', from: '21', to: '25', unit: '쪽' },
       { kind: 'questions', values: ['1', '4', '9'], unit: '번' },
       { kind: 'rounds', from: '2', to: '3', unit: '회' },
     ] }],
  });
  assert.equal(homeworkRule.status, 201);
  assert.deepEqual(homeworkRule.data.weekdays, []);
  assert.equal(homeworkRule.data.items[0].ranges.length, 4);
  assert.deepEqual(homeworkRule.data.items[0].ranges[2].values, ['1', '4', '9']);
  assert.equal(homeworkRule.data.items[0].ranges[3].kind, 'rounds');

  const taskRule = await c.post('/api/planning-v2/task-recurrence-rules', {
    title: '완료 후 다음 회차',
    recurrence: { trigger: 'completion', interval: 1 },
  });
  assert.equal(taskRule.status, 201);
  assert.deepEqual(taskRule.data.weekdays, []);
});


test('direct-origin CORS allows the idempotency header used by scanner retries', async () => {
  const c = new Client(base);
  const preflight = await c.request('OPTIONS', '/api/planning-v2/homework', undefined, {
    origin: 'http://localhost:5173',
    'access-control-request-headers': 'content-type,idempotency-key',
  });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /Idempotency-Key/i);
});


test('assigned homework requires an academy link and cannot be due on the academy day', async () => {
  const c = new Client(base);
  await c.login();
  const missingLink = await c.post('/api/planning-v2/homework', {
    title: '연결 없는 숙제', assigned_on: todayKST(), items: [],
  });
  assert.equal(missingLink.status, 400);

  const academyDate = addDays(todayKST(), 3);
  const academy = await c.post('/api/planning-v2/schedule/occurrences', {
    occurrence_key: 'deadline-academy:' + academyDate, title: '수학 학원', category: 'academy',
    local_date: academyDate, start_time: '18:00', end_time: '19:00',
  });
  const invalidDeadline = await c.post('/api/planning-v2/homework', {
    title: '마감 오류', academy_occurrence_id: academy.data.id,
    assigned_on: todayKST(), due_on: academyDate,
  });
  assert.equal(invalidDeadline.status, 400);
});

test('schedule expansion and recurring homework generation are numeric-weekday aware and idempotent', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const todayWeekday = new Date(today + 'T12:00:00Z').getUTCDay();
  const academyDate = addDays(today, 4);
  const academyWeekday = new Date(academyDate + 'T12:00:00Z').getUTCDay();

  const academyRule = await c.post('/api/planning-v2/schedule/rules', {
    title: '반복 영어 학원', category: 'academy', weekdays: undefined,
    recurrence: { weekdays: [academyWeekday] }, starts_on: academyDate,
    start_time: '17:00', end_time: '18:30',
  });
  assert.equal(academyRule.status, 201);
  const expanded = await c.post('/api/planning-v2/schedule/expand', {
    from: today, to: addDays(academyDate, 7),
  });
  assert.equal(expanded.status, 200);
  assert.ok(expanded.data.created >= 1);

  const homeworkRule = await c.post('/api/planning-v2/homework-rules', {
    title: '반복 영어 숙제', weekdays: [todayWeekday], academy_schedule_rule_id: academyRule.data.id,
    starts_on: today, items: [{ title: '교재 범위', duration_minutes: 40, range_kind: 'pages',
      range_from: '30', range_to: '45', ranges: [{ kind: 'pages', from: '30', to: '45', unit: '쪽' }] }],
  });
  assert.equal(homeworkRule.status, 201);

  const taskRule = await c.post('/api/planning-v2/task-recurrence-rules', {
    title: '매일 복습', weekdays: [todayWeekday], starts_on: today, duration_minutes: 15,
  });
  assert.equal(taskRule.status, 201);

  const generated = await c.post('/api/planning-v2/recurrence/expand', { from: today, to: today });
  assert.equal(generated.status, 200);
  assert.equal(generated.data.homeworkCreated, 1);
  assert.equal(generated.data.taskCreated, 1);

  const retry = await c.post('/api/planning-v2/recurrence/expand', { from: today, to: today });
  assert.equal(retry.status, 200);
  assert.equal(retry.data.homeworkCreated, 0);
  assert.equal(retry.data.taskCreated, 0);

  const overview = await c.get('/api/planning-v2/overview?from=' + today + '&to=' + academyDate);
  assert.equal(overview.status, 200);
  const homework = overview.data.homework.find(x => x.homework_rule_id === homeworkRule.data.id);
  assert.ok(homework);
  assert.equal(homework.status, 'assigned');
  assert.equal(homework.items.length, 1);
  assert.equal(homework.items[0].range_from, '30');
  assert.ok(overview.data.tasks.some(x => x.homework_item_id === homework.items[0].id));
  assert.ok(overview.data.tasks.some(x => x.origin === 'system'));
});

test('legacy QR homework tasks stay synchronized with Planning V2', async () => {
  const c = new Client(base);
  await c.login();
  const date = addDays(todayKST(), 2);
  const legacy = await c.post('/api/tasks', { title: 'QR 스캔 숙제', due_date: date, duration_minutes: 30 });
  assert.equal(legacy.status, 201);

  const first = await c.get('/api/planning-v2/overview?from=' + date + '&to=' + date);
  const mirrored = first.data.tasks.find(x => x.id === legacy.data.id);
  assert.ok(mirrored, 'new legacy tasks are mirrored into V2');
  assert.equal(mirrored.origin, 'legacy');

  const completed = await c.patch('/api/tasks/' + legacy.data.id, { completed: true });
  assert.equal(completed.status, 200);
  const second = await c.get('/api/planning-v2/overview?from=' + date + '&to=' + date);
  assert.equal(second.data.tasks.find(x => x.id === legacy.data.id).status, 'completed');

  const deleted = await c.del('/api/tasks/' + legacy.data.id);
  assert.equal(deleted.status, 200);
  const third = await c.get('/api/planning-v2/overview?from=' + date + '&to=' + date);
  assert.equal(third.data.tasks.find(x => x.id === legacy.data.id).status, 'cancelled');
});

test('legacy recurring academy events are materialized as busy V2 occurrences', async () => {
  const c = new Client(base);
  await c.login();
  const date = addDays(todayKST(), 3);
  const weekday = new Date(date + 'T12:00:00Z').getUTCDay();
  const legacy = await c.post('/api/recurring-events', {
    title: '기존 영어 학원', weekday, start_time: '18:00', end_time: '19:00', category: '학원',
  });
  assert.equal(legacy.status, 201);

  const expanded = await c.post('/api/planning-v2/schedule/expand', { from: date, to: date });
  assert.equal(expanded.status, 200);
  assert.ok(expanded.data.legacyBusy >= 1);
  const overview = await c.get('/api/planning-v2/overview?from=' + date + '&to=' + date);
  assert.ok(overview.data.occurrences.some(x => x.title === '기존 영어 학원' && x.category === 'academy'));
});


test('linked legacy repeating homework is regenerated and replanned before its academy day', async () => {
  const c = new Client(base);
  await c.login();
  const today = todayKST();
  const academyDate = addDays(today, 5);
  const weekday = new Date(academyDate + 'T12:00:00Z').getUTCDay();

  const academy = await c.post('/api/recurring-events', {
    title: '반복 숙제 연결 학원', weekday, start_time: '17:00', end_time: '18:00', category: '학원',
    valid_from: today,
  });
  assert.equal(academy.status, 201);

  const routine = await c.post('/api/tasks/routines', {
    title: '연결된 반복 영어 숙제', duration_minutes: 30,
  });
  assert.equal(routine.status, 201);

  const linked = await c.post('/api/materials/academy-links/by-title', {
    title: '반복 숙제 연결 학원', routine_id: routine.data.id, on: true,
  });
  assert.equal(linked.status, 200);
  assert.ok(linked.data.linked >= 1);

  const generated = await c.post('/api/tasks/routines/expand', { from: today, to: academyDate });
  assert.equal(generated.status, 200);
  assert.ok(generated.data.routines >= 1);

  const applied = await c.post('/api/planning-v2/assignment/apply', {
    from: today, to: academyDate, replan: true,
  });
  assert.equal(applied.status, 200);
  const task = applied.data.applied.find((x) => x.title === '연결된 반복 영어 숙제');
  assert.ok(task, applied.data.message);
  assert.ok(task.planned_date < addDays(academyDate, -1), 'repeating homework must be scheduled before its due day, not merely the academy day');
});
