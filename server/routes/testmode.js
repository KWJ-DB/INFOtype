// @ts-check
/**
 * 테스트 모드 (settings): buttons that make what would happen at 독서실 happen now — 입실, 퇴실, 외출, 자리 착석/비움,
 * 학원 일찍 끝남, a missed 관리 교시, notifications — so the student can see how the kiosk and the parents' page react.
 * Everything made here is marked and cleared with one button.
 */
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { notify } from '../lib/push.js';
import { parse, z } from '../lib/validate.js';
import { todayKST } from '../lib/dates.js';
import { getUser, userSettings } from '../lib/accounts.js';
import { recordSeat } from './kiosk.js';
import { clearBusy } from './schedule.js';

const router = Router();
const hm = (/** @type {Date} */ d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

router.post('/test/:action', async (req, res) => {
  const userId = req.session.userId;
  const action = parse(z.enum(['enter', 'leave', 'outing', 'seated', 'away', 'academy', 'notify-me', 'notify-parents', 'missed', 'clear', 'clear-kiosk-today']), req.params.action);
  const settings = userSettings(await getUser(userId));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const now = Date.now();
  const min = (/** @type {number} */ m) => new Date(now - m * 60_000);
  let text = '';
  switch (action) {
    case 'enter':
      // the kiosk seeing the face counts as 입실
      await exec(`INSERT INTO kiosk_seen(user_id, started_at, last_at, test) VALUES($1, now(), now(), true)`, [userId]);
      text = `입실 ${hm(new Date())}`;
      break;
    case 'leave': {
      // 그린램프 counted a stay that just ended: in an hour ago, out now
      await exec(`INSERT INTO cafe_visits(id,user_id,date,entered_at,left_at,minutes,error_minutes,test) VALUES($1,$2,$3,$4,now(),60,1,true)`, [uuid(), userId, today, min(60)]);
      text = `퇴실 ${hm(new Date())}`;
      break;
    }
    case 'outing':
      // out 20 minutes ago, back now
      await exec(`INSERT INTO cafe_visits(id,user_id,date,entered_at,left_at,minutes,error_minutes,test) VALUES($1,$2,$3,$4,$5,60,1,true)`, [uuid(), userId, today, min(80), min(20)]);
      await exec(`INSERT INTO kiosk_seen(user_id, started_at, last_at, test) VALUES($1, now(), now(), true)`, [userId]);
      text = `외출 ${hm(min(20))} → 복귀 ${hm(new Date())}`;
      break;
    case 'seated':
    case 'away': {
      const r = await recordSeat(userId, action, true);
      text = r.same ? `이미 ${action === 'seated' ? '착석' : '자리 비움'} 상태예요` : action === 'seated' ? '자리 착석' : '자리 비움';
      break;
    }
    case 'academy':
      await exec(`INSERT INTO kiosk_seat(id, user_id, kind, detail, reason, test) VALUES($1,$2,'academy',$3,'early',true)`, [uuid(), userId, `테스트 학원 일찍 끝남 (${hm(min(-30))} → ${hm(new Date())})`]);
      await notify(userId, 'parents', { title: '학원 일찍 끝남', body: `테스트 학원 · 독서실 도착 ${hm(new Date())}`, tag: `academy-test-${now}` });
      text = '학원 일찍 끝남';
      break;
    case 'notify-me':
      await notify(userId, 'student', { title: 'CheckIn 테스트', body: `학생 알림 ${hm(new Date())}`, tag: `test-${now}`, url: '/' });
      text = '학생 기기로 알림을 보냈어요';
      break;
    case 'notify-parents':
      await notify(userId, 'parents', { title: 'CheckIn 테스트', body: `학부모 알림 ${hm(new Date())}`, tag: `test-${now}` });
      text = '학부모 기기로 알림을 보냈어요';
      break;
    case 'missed': {
      // a 관리 교시 that was missed today (the kiosk asks why, the parents see it): the last period already over
      const times = /** @type {[string, string][]} */ (settings.managed?.times ?? []);
      const kst = new Date(now + 9 * 3600e3);
      const nowMin = kst.getUTCHours() * 60 + kst.getUTCMinutes();
      const toMin = (/** @type {string} */ t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
      let n = 1;
      times.forEach(([, e], i) => { if (toMin(e) <= nowMin) n = i + 1; });
      const [st, en] = times[n - 1] ?? ['09:00', '09:50'];
      // studied -1 marks it as made by the test button
      await exec(`INSERT INTO managed_checks(user_id,date,period,start_time,end_time,studied,cafe,result,reason) VALUES($1,$2,$3,$4,$5,-1,0,'missed','')
        ON CONFLICT (user_id, date, period) DO NOTHING`, [userId, today, n, st, en]);
      text = `${n}교시를 결석으로 만들었어요 (키오스크가 사유를 물어요)`;
      break;
    }
    case 'clear-kiosk-today': {
      // the kiosk's own 입실 records of today (a face it saw), e.g. one made by mistake
      const start = new Date(Date.parse(`${today}T00:00:00+09:00`) + Number(settings.dayResetHour ?? 4) * 3600e3);
      await exec(`DELETE FROM kiosk_seen WHERE user_id=$1 AND last_at >= $2`, [userId, start]);
      text = '오늘 키오스크 입실 기록을 지웠어요';
      break;
    }
    case 'clear':
      await exec(`DELETE FROM cafe_visits WHERE user_id=$1 AND test`, [userId]);
      await exec(`DELETE FROM kiosk_seat WHERE user_id=$1 AND test`, [userId]);
      await exec(`DELETE FROM kiosk_seen WHERE user_id=$1 AND test`, [userId]);
      await exec(`DELETE FROM managed_checks WHERE user_id=$1 AND studied=-1`, [userId]);
      text = '테스트 기록을 지웠어요';
      break;
  }
  clearBusy(userId);
  res.json({ ok: true, text });
});

/** Today's kiosk 입실 records (a face it saw), each removable on its own. */
router.get('/test/kiosk-today', async (req, res) => {
  const userId = req.session.userId;
  const settings = userSettings(await getUser(userId));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  const start = new Date(Date.parse(`${today}T00:00:00+09:00`) + Number(settings.dayResetHour ?? 4) * 3600e3);
  const rows = await many(`SELECT id, started_at, last_at FROM kiosk_seen WHERE user_id=$1 AND last_at >= $2 ORDER BY started_at`, [userId, start]);
  res.json(rows.map((r) => ({ id: String(r.id), from: hm(new Date(r.started_at)), to: hm(new Date(r.last_at)) })));
});
router.delete('/test/kiosk-seen/:id', async (req, res) => {
  await exec(`DELETE FROM kiosk_seen WHERE id=$1 AND user_id=$2`, [Number(req.params.id) || 0, req.session.userId]);
  clearBusy(req.session.userId);
  res.json({ ok: true });
});

/** How many test records there are (the clear button shows it). */
router.get('/test', async (req, res) => {
  const userId = req.session.userId;
  const r = await one(`SELECT (SELECT count(*) FROM cafe_visits WHERE user_id=$1 AND test) + (SELECT count(*) FROM kiosk_seat WHERE user_id=$1 AND test)
    + (SELECT count(*) FROM kiosk_seen WHERE user_id=$1 AND test) + (SELECT count(*) FROM managed_checks WHERE user_id=$1 AND studied=-1) AS n`, [userId]);
  res.json({ n: Number(r?.n ?? 0) });
});

export default router;
