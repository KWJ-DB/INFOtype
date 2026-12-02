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
