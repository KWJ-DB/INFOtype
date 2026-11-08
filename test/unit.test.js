// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeGradebook, letterFor, normalizeCutoffs, itemMax } from '../server/lib/grading.js';
import { autoPlace, freeSlots, mergeIntervals } from '../server/lib/scheduler.js';
import { makeIcs, patchTaskIcs, foldIcs } from '../server/lib/ics.js';
import { addDays, mondayOf, isValidDate } from '../server/lib/dates.js';
import { normalizePhone } from '../server/routes/auth.js';
import { htmlToText } from '../server/routes/mail.js';

test('dates helpers', () => {
  assert.equal(mondayOf('2026-10-17'), '2026-10-12'); // Saturday → Monday
  assert.equal(mondayOf('2026-10-18'), '2026-10-12'); // Sunday belongs to the previous week
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(isValidDate('2026-02-30'), false);
});

test('phone normalisation', () => {
  assert.equal(normalizePhone('010-1234-5678'), '+821012345678');
  assert.equal(normalizePhone('+82 10 1234 5678'), '+821012345678');
  assert.throws(() => normalizePhone('12'));
});

test('letter grades and cutoffs', () => {
  const c = normalizeCutoffs('A-E', { A: 90, B: 80, C: 70, D: 60 });
  assert.equal(letterFor(90, 'A-E', c), 'A');
  assert.equal(letterFor(89.9, 'A-E', c), 'B');
  assert.equal(letterFor(10, 'A-E', c), 'E');
  assert.equal(letterFor(70, 'A-C', normalizeCutoffs('A-C', {})), 'B');
  assert.throws(() => normalizeCutoffs('A-E', { A: 80, B: 85 }));
});

test('gradebook: rubric items, weights, ranks', () => {
  const rubric = [
    { criterion: '내용', levels: [{ label: '상', points: 10 }, { label: '중', points: 7 }, { label: '하', points: 4 }] },
    { criterion: '발표', levels: [{ label: '상', points: 5 }, { label: '하', points: 2 }] },
  ];
  assert.equal(itemMax(/** @type {any} */ ({ rubric })), 15);
  const items = [
    { id: 'w', name: '지필', kind: 'written', weight: 60, max_score: 100, rubric: [] },
    { id: 'p', name: '수행', kind: 'performance', weight: 40, max_score: 15, rubric },
  ];
  const students = [{ id: 'a', name: 'A', number: 1 }, { id: 'b', name: 'B', number: 2 }, { id: 'c', name: 'C', number: 3 }];
  const scores = [
    { student_id: 'a', item_id: 'w', score: 95, rubric_levels: {} },
    { student_id: 'a', item_id: 'p', score: null, rubric_levels: { 0: 0, 1: 0 } }, // 15/15
    { student_id: 'b', item_id: 'w', score: 70, rubric_levels: {} },
    { student_id: 'b', item_id: 'p', score: null, rubric_levels: { 0: 1, 1: 1 } }, // 9/15
    { student_id: 'c', item_id: 'w', score: 80, rubric_levels: {} }, // missing rubric → incomplete
  ];
  const r = computeGradebook({ scale: 'A-E', cutoffs: { A: 90, B: 80, C: 70, D: 60 }, round_digits: 1 }, items, students, scores);
  assert.equal(r.weightsValid, true);
  const [a, b, c] = r.rows;
  assert.equal(a.total, 97); // 57 + 40
  assert.equal(a.letter, 'A');
  assert.equal(b.total, 66); // 42 + 24
  assert.equal(b.letter, 'D');
  assert.equal(c.complete, false);
  assert.equal(c.letter, null);
  assert.equal(a.rank, 1);
  assert.equal(b.rank, 2);
  assert.deepEqual(r.distribution, { A: 1, B: 0, C: 0, D: 1, E: 0 });
  assert.equal(r.summary.average, 81.5);
});

test('free slots and auto placement', () => {
  assert.deepEqual(mergeIntervals([[60, 120], [100, 180], [200, 210]]), [[60, 180], [200, 210]]);
  const free = freeSlots([[9 * 60, 12 * 60], [13 * 60, 16 * 60]], { dayStart: 8 * 60, dayEnd: 18 * 60, minMinutes: 30 });
  assert.deepEqual(free, [[480, 540], [720, 780], [960, 1080]]);
  const { placed, unplaced } = autoPlace(
    [
      { id: 'big', due_date: '2026-10-20', duration_minutes: 90, priority: 'normal' },
      { id: 'urgent', due_date: '2026-10-19', duration_minutes: 50, priority: 'high' },
      { id: 'huge', due_date: '2026-10-19', duration_minutes: 600 },
    ],
    { '2026-10-19': [[480, 540]], '2026-10-20': [[600, 720]] },
  );
  assert.deepEqual(placed.find((p) => p.id === 'urgent'), { id: 'urgent', date: '2026-10-19', start_time: '08:00', minutes: 50, part: 1, parts: 1 });
  // Fits whole in one gap before it is due: kept whole.
  assert.deepEqual(placed.filter((p) => p.id === 'big').map((p) => [p.date, p.start_time, p.minutes]), [['2026-10-20', '10:00', 90]]);
  assert.deepEqual(unplaced, ['huge']);
  // No single gap is long enough: split over the earliest gaps before the deadline.
  const split = autoPlace([{ id: 'essay', due_date: '2026-10-21', duration_minutes: 150 }], { '2026-10-19': [[1200, 1290]], '2026-10-20': [[1200, 1290]], '2026-10-21': [[1200, 1230]] });
  assert.deepEqual(split.placed.map((p) => [p.date, p.minutes, p.part, p.parts]), [['2026-10-19', 90, 1, 2], ['2026-10-20', 60, 2, 2]]);
  // Not enough room before the deadline: what fits is placed, the rest is reported.
  const part = autoPlace([{ id: 'long', due_date: '2026-10-19', duration_minutes: 200 }], { '2026-10-19': [[1200, 1290]] });
  assert.deepEqual(part.placed.map((p) => p.minutes), [90]);
  assert.deepEqual(part.remaining, { long: 110 });
});

test('ICS generation and patching', () => {
  const ics = makeIcs([
    { uid: 'a@x', title: '수업, 준비; 끝', date: '2026-10-19', time: '23:30', duration: 60 },
    { uid: 'b@x', title: '종일', date: '2026-10-20' },
  ]);
  assert.match(ics, /DTEND;TZID=Asia\/Seoul:20261020T003000/);
  assert.ok(ics.includes('SUMMARY:수업\\, 준비\\; 끝'));
  assert.match(ics, /DTSTART;VALUE=DATE:20261020/);
  assert.ok(ics.split('\r\n').every((l) => l.length <= 75));
  const patched = patchTaskIcs(ics.replace(/BEGIN:VEVENT[\s\S]*?END:VEVENT\r\n(?=BEGIN:VEVENT)/, ''), { title: '바뀜', due_date: '2026-11-01', start_time: '09:00', duration_minutes: 30 });
  assert.match(patched, /SUMMARY:바뀜/);
  assert.match(patched, /DTSTART;TZID=Asia\/Seoul:20261101T090000/);
  assert.ok(foldIcs('x'.repeat(200)).includes('\r\n '));
});

test('mail html to text', () => {
  assert.equal(htmlToText('<p>안녕<br>하세요</p><script>x</script>&amp;'), '안녕\n하세요\n &');
});

import { nextOccurrence, splitAmount } from '../server/lib/study.js';

test('recurring task dates', () => {
  assert.equal(nextOccurrence('2026-10-16', 'daily'), '2026-10-17');
  assert.equal(nextOccurrence('2026-10-16', 'weekdays'), '2026-10-19'); // Fri → Mon
  assert.equal(nextOccurrence('2026-10-16', 'weekly'), '2026-10-23');
  assert.equal(nextOccurrence('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(nextOccurrence('2026-12-15', 'monthly'), '2027-01-15');
});

test('split pages over study days', () => {
  // Mon–Fri only, 2026-10-19 (Mon) … 2026-10-25 (Sun): 5 days, 52 pages → 11,11,10,10,10
  const parts = splitAmount({ from: '2026-10-19', to: '2026-10-25', start: 1, end: 52, weekdays: [1, 2, 3, 4, 5] });
  assert.equal(parts.length, 5);
  assert.deepEqual(parts.map((p) => p.to - p.from + 1), [11, 11, 10, 10, 10]);
  assert.equal(parts[0].from, 1);
  assert.equal(parts[4].to, 52);
  assert.equal(splitAmount({ from: '2026-10-19', to: '2026-10-25', start: 1, end: 3, weekdays: [1, 2, 3, 4, 5] }).length, 3);
});

import { studyDate } from '../server/lib/dates.js';

test('late-night study counts toward the previous day', () => {
  // 01:30 KST on 10/18 is 16:30 UTC on 10/17.
  const lateNight = new Date('2026-10-17T16:30:00Z');
  assert.equal(studyDate(lateNight, 0), '2026-10-18');
  assert.equal(studyDate(lateNight, 4), '2026-10-17');
  assert.equal(studyDate(new Date('2026-10-17T20:00:00Z'), 4), '2026-10-18'); // 05:00 KST is a new day
});

test('day window and intervals across midnight', async () => {
  const { dayWindow, fromMinutes } = await import('../server/lib/dates.js');
  const { interval } = await import('../server/lib/scheduler.js');
  assert.deepEqual(dayWindow('07:00', '02:00'), { start: 420, end: 1560, overnight: true });
  assert.deepEqual(dayWindow('07:00', '23:59'), { start: 420, end: 1439, overnight: false });
  assert.equal(fromMinutes(25 * 60 + 30), '01:30');
  assert.deepEqual(interval('23:30', '01:00'), [1410, 1500]);
});

test('calendar events spanning several days and repeating events are expanded', async () => {
  const ical = (await import('node-ical')).default;
  const { expandEvent } = await import('../server/lib/ics.js');
  const parsed = ical.parseICS(
    [
      'BEGIN:VCALENDAR', 'VERSION:2.0',
      'BEGIN:VEVENT', 'UID:trip', 'DTSTART;VALUE=DATE:20261020', 'DTEND;VALUE=DATE:20261023', 'SUMMARY:수학여행', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:camp', 'DTSTART;TZID=Asia/Seoul:20261023T180000', 'DTEND;TZID=Asia/Seoul:20261025T120000', 'SUMMARY:캠프', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:academy', 'DTSTART;TZID=Asia/Seoul:20261019T190000', 'DTEND;TZID=Asia/Seoul:20261019T210000',
      'RRULE:FREQ=WEEKLY;BYDAY=MO,WE', 'EXDATE;TZID=Asia/Seoul:20261021T190000', 'SUMMARY:학원', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:academy', 'RECURRENCE-ID;TZID=Asia/Seoul:20261026T190000', 'DTSTART;TZID=Asia/Seoul:20261026T200000',
      'DTEND;TZID=Asia/Seoul:20261026T220000', 'SUMMARY:학원 보강', 'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n'),
  );
  const items = Object.values(parsed).filter((x) => x.type === 'VEVENT');
  const byUid = (/** @type {string} */ uid) => items.find((x) => x.uid === uid);

  const trip = expandEvent(byUid('trip'), '2026-10-19', '2026-10-25');
  assert.deepEqual(trip.map((e) => e.date), ['2026-10-20', '2026-10-21', '2026-10-22']);
  assert.ok(trip.every((e) => e.allDay && e.dayCount === 3));
  // Asking from the middle of the trip still shows the remaining days.
  assert.deepEqual(expandEvent(byUid('trip'), '2026-10-21', '2026-10-25').map((e) => e.date), ['2026-10-21', '2026-10-22']);

  const camp = expandEvent(byUid('camp'), '2026-10-19', '2026-10-25');
  assert.deepEqual(camp.map((e) => [e.date, e.time, e.duration, e.allDay]), [
    ['2026-10-23', '18:00', 360, false],
    ['2026-10-24', '', 1440, true],
    ['2026-10-25', '00:00', 720, false],
  ]);

  const academy = expandEvent(byUid('academy'), '2026-10-19', '2026-10-28');
  assert.deepEqual(academy.map((e) => `${e.date} ${e.time} ${e.title}`), [
    '2026-10-19 19:00 학원', // the 21st is deleted
    '2026-10-26 20:00 학원 보강', // moved occurrence
    '2026-10-28 19:00 학원',
  ]);
  assert.equal(new Set(academy.map((e) => e.uid)).size, 3, 'each occurrence has its own id');
});

test('Kakao text is split under the 200-character limit without cutting lines', async () => {
  const { splitForKakao, KAKAO_TEXT_MAX } = await import('../server/routes/kakao.js');
  const lines = Array.from({ length: 30 }, (_, i) => `· ${i}교시 과목 이름 ${'가'.repeat(12)}`);
  const parts = splitForKakao(['내일 정리', '', '시간표', ...lines].join('\n'));
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(p.length <= KAKAO_TEXT_MAX, `part too long: ${p.length}`);
  assert.equal(parts.join('\n').replace(/\n+/g, '\n'), ['내일 정리', '', '시간표', ...lines].join('\n').replace(/\n+/g, '\n'));
  assert.deepEqual(splitForKakao('짧은 글'), ['짧은 글']);
  assert.ok(splitForKakao('가'.repeat(500)).every((p) => p.length <= KAKAO_TEXT_MAX));
});

test('neis without a key reads every 5-row page', async () => {
  const { neis } = await import('../server/lib/neis.js');
  const original = globalThis.fetch;
  const all = Array.from({ length: 12 }, (_, i) => ({ AA_YMD: `202610${String(10 + i)}`, EVENT_NM: `행사${i}` }));
  globalThis.fetch = /** @type {any} */ (async (/** @type {any} */ input) => {
    const u = new URL(String(input));
    const page = Number(u.searchParams.get('pIndex'));
    const size = Number(u.searchParams.get('pSize'));
    const row = all.slice((page - 1) * size, page * size);
    return new Response(JSON.stringify(row.length ? { SchoolSchedule: [{ head: [{ list_total_count: 12 }] }, { row }] } : { RESULT: { CODE: 'INFO-200' } }));
  });
  try {
    const rows = await neis('SchoolSchedule', { AA_FROM_YMD: '20261001', AA_TO_YMD: '20261231' }, '');
    assert.equal(rows.length, 12);
  } finally {
    globalThis.fetch = original;
  }
});

test('컴시간 names match NEIS subjects: sections ignored, abbreviations accepted', async () => {
  const { sameSubject } = await import('../server/lib/classify.js');
  assert.equal(sameSubject('영어', '영어A'), true);
  assert.equal(sameSubject('기술가정', '기가B'), true);
  assert.equal(sameSubject('수학', '영어A'), false);
  assert.equal(sameSubject('반별체험', '국어'), false);
});

test('autoPlace: routine homework goes after that day\'s classes when there is room, else earlier', async () => {
  const { autoPlace } = await import('../server/lib/scheduler.js');
  const free = { '2026-11-02': [[7 * 60, 8 * 60 + 25], [15 * 60, 22 * 60]] };
  const r = autoPlace([{ id: 'a', due_date: '2026-11-02', duration_minutes: 30, only_on: '2026-11-02' }], free, { afterByDate: { '2026-11-02': 14 * 60 + 40 } });
  assert.equal(r.placed[0].start_time, '15:00');
  const r2 = autoPlace([{ id: 'b', due_date: '2026-11-02', duration_minutes: 30, only_on: '2026-11-02' }], { '2026-11-02': [[7 * 60, 8 * 60]] }, { afterByDate: { '2026-11-02': 14 * 60 } });
  assert.equal(r2.placed[0].start_time, '07:00');
});

test('토요휴업일 in any spelling is recognised', async () => {
  const { isSaturdayOff } = await import('../server/routes/school.js');
  for (const t of ['토요휴업일', '토요 휴업일', ' 토요휴업일 ', '토요휴업']) assert.equal(isSaturdayOff(t), true, t);
  assert.equal(isSaturdayOff('개교기념일'), false);
});

import { taskEnd, targetEnd } from '../server/routes/materials.js';
test('repeating-homework slot without a range never reads a page from the book title', () => {
  assert.equal(taskEnd('아키 숙제 · Grammar Up 3'), null);
  assert.equal(taskEnd('수학 p.12-15'), 15);
  assert.equal(taskEnd('국어 20쪽'), 20);
  assert.equal(targetEnd({ title: '아키 숙제 · 쎈 3회', routine_id: 'r', material_page_to: null }), null);
  assert.equal(targetEnd({ title: '아키 숙제 · 쎈 · 12–15쪽', routine_id: 'r', material_page_to: 15 }), 15);
  assert.equal(targetEnd({ title: '쎈 3회', routine_id: null, material_page_to: null }), 3);
});
