// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUseInfo, planDays, todayMinutes } from '../server/lib/greenlamp.js';
import { categoryOf } from '../server/routes/import.js';

const PAGE = `<div>이용기간 26.10.10 ~ 26.11.09</div><dl><dt>최근이용일</dt><dd>26.10.18</dd></dl>
  <dt>어제 학습시간</dt><dd>5시간 26분 </dd><dt>총 학습시간</dt><dd>33시간 33분 </dd>`;

test('greenlamp: read the study summary and spread the unknown days evenly', () => {
  const info = parseUseInfo(PAGE);
  assert.deepEqual(info, { yesterday: 326, total: 2013, periodStart: '2026-10-10', lastUsed: '2026-10-18' });
  const first = planDays(null, /** @type {any} */ (info), '2026-10-17');
  assert.equal(first[0][0], '2026-10-17');
  assert.equal(first[0][1], 326);
  assert.equal(first.length, 8, 'yesterday plus 10/10–10/16');
  assert.equal(first.slice(1).reduce((s, [, m]) => s + m, 0), 2013 - 326, 'the rest of the total is shared out');
  // Next morning: only the new yesterday is written.
  const next = planDays({ periodStart: '2026-10-10', total: 2013, yesterday: 326, lastDay: '2026-10-17' }, { yesterday: 300, total: 2313, periodStart: '2026-10-10' }, '2026-10-18');
  assert.deepEqual(next, [['2026-10-18', 300]]);
  // Same day again: nothing to do.
  assert.deepEqual(planDays({ periodStart: '2026-10-10', total: 2313, yesterday: 300, lastDay: '2026-10-18' }, { yesterday: 300, total: 2313, periodStart: '2026-10-10' }, '2026-10-18'), []);
  // Missed two days: they share what is unaccounted for.
  const gap = planDays({ periodStart: '2026-10-10', total: 2313, yesterday: 300, lastDay: '2026-10-18' }, { yesterday: 200, total: 2913, periodStart: '2026-10-10' }, '2026-10-21');
  assert.deepEqual(gap, [['2026-10-21', 200], ['2026-10-19', 200], ['2026-10-20', 200]]);
});

test('apple events are sorted into 학교 / 학원 / 집 / 대회', () => {
  assert.equal(categoryOf('대구학생로봇경진대회 본선'), '대회');
  assert.equal(categoryOf('릴라ET'), '학원');
  assert.equal(categoryOf('지대연 물리1'), '학원');
  assert.equal(categoryOf('중국어수행3'), '학교');
  assert.equal(categoryOf('3학년 기말고사'), '학교');
  assert.equal(categoryOf('가족 외식'), '집');
  assert.equal(categoryOf('수학', '학원 캘린더'), '학원');
});

test('today gets the part of the total not on earlier days', () => {
  // 36:35 total, 35:17 recorded for 10/10–10/18 → 1:18 today.
  assert.equal(todayMinutes(2195, 2117), 78);
  assert.equal(todayMinutes(743, 720), 23, 'today keeps only the 23 minutes beyond earlier recorded time');
  assert.equal(todayMinutes(100, 150), 0);
});

test('greenlamp: 그린벨 shows the room and seat while inside, "-" when out', async () => {
  const { parseSeat } = await import('../server/lib/greenlamp.js');
  const page = (room, seat) => `<div class="info-section"><div class="label">내가 이용 중 열람실</div>
    <div class="value">${room}</div></div><div class="divider"></div><div class="info-section"><div class="label">내 좌석</div>
    <div class="value">\n<div class="value">${seat}</div>\n</div></div>`;
  assert.deepEqual(parseSeat(page('-', '-')), { room: '', seat: '' });
  assert.deepEqual(parseSeat(page('클래스룸', 'C12')), { room: '클래스룸', seat: 'C12' });
  assert.deepEqual(parseSeat(page('스퀘어', 'G05')), { room: '스퀘어', seat: 'G05' });
  assert.equal(parseSeat('<html>login</html>'), null);
});
