// @ts-check
/**
 * 키오스크 sittings: at the study café the phone is handed in, so the iPad starts and ends the sitting. Starting is a
 * save like any other (passkey); ending only closes the open one (no prompt, so it can end itself when the time is up).
 */
import { seatChanged, seatVer, seatWait } from '../lib/seatBus.js';
import { waitLiveSequence } from '../lib/live.js';
import { Router } from 'express';
import { exec, many, one, trackRequestTask, withAdvisoryLock } from '../db/pool.js';
import { parse, z, zText } from '../lib/validate.js';
import { badRequest } from '../lib/errors.js';
import { recordStudySession } from './study.js';
import { randomToken, uuid } from '../lib/crypto.js';
import { notify } from '../lib/push.js';
import crypto from 'node:crypto';
import { smallUpload } from '../middleware.js';
import { config } from '../config.js';

const router = Router();

router.get('/kiosk/sitting', async (req, res) => {
  res.json({ sitting: (await one(`SELECT task_id, subject, title, started_at, until, paused_at, paused_seconds FROM open_sittings WHERE user_id=$1`, [req.session.userId])) ?? null });
});
router.post('/kiosk/sitting', async (req, res) => {
  const b = parse(z.object({ task_id: z.string().uuid().nullable().optional(), subject: zText(40).default(''), title: zText(120).default(''), until: z.string().datetime({ offset: true }).nullable().optional() }), req.body ?? {});
  if (b.task_id && !(await one('SELECT 1 FROM tasks WHERE id=$1 AND user_id=$2', [b.task_id, req.session.userId]))) throw badRequest('할 일을 찾을 수 없어요.');
  await endSitting(req.session.userId);
  await exec(`INSERT INTO open_sittings(user_id, task_id, subject, title, started_at, until) VALUES($1,$2,$3,$4,now(),$5)
    ON CONFLICT (user_id) DO UPDATE SET task_id=EXCLUDED.task_id, subject=EXCLUDED.subject, title=EXCLUDED.title, started_at=now(), until=EXCLUDED.until`,
  [req.session.userId, b.task_id ?? null, b.subject, b.title, b.until ?? null]);
  res.status(201).json({ sitting: await one(`SELECT task_id, subject, title, started_at, until FROM open_sittings WHERE user_id=$1`, [req.session.userId]) });
});
export const kioskHash = (/** @type {string} */ t) => crypto.createHash('sha256').update(t).digest('hex');

/** 키오스크 얼굴 on the account: the setting-up pictures as numbers (128 each). */
router.get('/face', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const row = await one('SELECT descriptors, updated_at FROM face_profiles WHERE user_id=$1', [req.session.userId]);
  res.json({ descriptors: row?.descriptors ?? [], updated_at: row?.updated_at ?? null });
});
router.put('/face', async (req, res) => {
  const { descriptors } = parse(z.object({ descriptors: z.array(z.array(z.number()).length(128)).min(4).max(300) }), req.body);
  await exec(`INSERT INTO face_profiles(user_id, descriptors) VALUES($1,$2::jsonb) ON CONFLICT (user_id) DO UPDATE SET descriptors=EXCLUDED.descriptors, updated_at=now()`, [req.session.userId, JSON.stringify(descriptors)]);
  res.json({ ok: true, n: descriptors.length });
});
router.delete('/face', async (req, res) => {
  await exec('DELETE FROM face_profiles WHERE user_id=$1', [req.session.userId]);
  res.json({ ok: true });
});

/** 학생 앱 address: shown in settings; making a new one (this save asks for the passkey) retires the old one. */
router.get('/student-link', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const row = await one('SELECT token FROM student_links WHERE user_id=$1', [req.session.userId]);
  res.json({ token: row?.token ?? null });
});
router.post('/student-link', async (req, res) => {
  const token = randomToken(24);
  await exec(`INSERT INTO student_links(user_id, token) VALUES($1,$2) ON CONFLICT (user_id) DO UPDATE SET token=EXCLUDED.token, created_at=now()`, [req.session.userId, token]);
  res.status(201).json({ token });
});

/** Set the iPad up as the kiosk (this save asks for the passkey); from then on its saves carry the token instead. */
router.post('/kiosk/pair', async (req, res) => {
  const token = randomToken(32);
  await exec(`INSERT INTO kiosk_devices(id, user_id, token_hash) VALUES($1,$2,$3)`, [uuid(), req.session.userId, kioskHash(token)]);
  res.status(201).json({ token });
});

const hm = (/** @type {Date} */ d) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);

/**
 * 자리 착석 / 자리 비움 from the kiosk (only the student's own face counts). The parents hear each change; coming back
 * after being away returns how long it was, so the kiosk can ask why.
 */
/** Keep a change of 자리 착석 / 자리 비움 and tell the parents (the kiosk, or the test buttons). */
/** 00:30 to 04:00 (KST): the kiosk's face check counts for nothing (no 착석, no 자리 비움, no 독서실 presence). */
export function quietHours(now = Date.now()) {
  if (process.env.NODE_ENV === 'test') return false;
  const k = new Date(now + 9 * 3600e3);
  const m = k.getUTCHours() * 60 + k.getUTCMinutes();
  return m >= 30 && m < 240;
}
/** Away from and back within one break (:50 to the next hour, KST). */
export function inBreak(/** @type {Date} */ awayAt, /** @type {Date} */ backAt) {
  const k = (/** @type {Date} */ d) => new Date(d.getTime() + 9 * 3600e3);
  // 자리 비움 is written 30 seconds after the face was last seen: the student got up then (moving is allowed from :50)
  const from = k(new Date(awayAt.getTime() - 30_000)), to = k(backAt);
  const end = new Date(from); end.setUTCMinutes(0, 0, 0); end.setUTCHours(end.getUTCHours() + 1);
  return from.getUTCMinutes() >= 50 && to <= end;
}
/** Up to 15 minutes is 자리비움; 15 minutes to 2 hours is 외출; 2 hours or more is 퇴실. */
export function awayKind(/** @type {number} */ durationMs) {
  if (durationMs <= 15 * 60 * 1000) return 'away';
  if (durationMs < 2 * 60 * 60 * 1000) return 'outing';
  return 'left';
}
export function isAutomaticBreak(/** @type {number} */ durationMs, /** @type {Date} */ awayAt, /** @type {Date} */ backAt) {
  return inBreak(awayAt, backAt);
}

async function recordSeatUnlocked(/** @type {string} */ userId, /** @type {'seated' | 'away'} */ state, test = false) {
  if (quietHours()) return { ok: true, ignored: true, away: null, awayId: null };
  const last = await one(`SELECT id, kind, at, reason FROM kiosk_seat WHERE user_id=$1 AND kind IN ('seated','away') ORDER BY at DESC LIMIT 1`, [userId]);
  // the same as the last kiosk record, unless the student left the 독서실 (그린램프 퇴실) after it: sitting down again is new
  const leftSince = last?.kind === 'seated' && state === 'seated'
    ? await one(`SELECT 1 FROM cafe_visits WHERE user_id=$1 AND left_at > $2 AND left_at <= now() LIMIT 1`, [userId, last.at]).catch(() => null)
    : null;
  if (last?.kind === state && !leftSince) return { ok: true, same: true, away: null, awayId: null };
  // 자리비움 판정의 유예는 카메라 감지 단계에서 처리한다.
  // 착석 직후라는 이유로 서버가 실제 화장실 이동을 60초간 무시하지 않도록 한다.
  const id = uuid();
  const row = await one(`INSERT INTO kiosk_seat(id, user_id, kind, test) VALUES($1,$2,$3,$4) RETURNING at`, [id, userId, state, test]);
  const at = new Date(row?.at ?? Date.now());
  seatChanged(userId);
  if (state === 'away') stopWatch(userId);
  // the study timer stops while away from the seat and runs again on sitting down (the only pause there is)
  const { scanActions } = await import('./materials.js');
  await scanActions.pause(userId, state === 'away').catch(() => null);
  const awayMs = state === 'seated' && last?.kind === 'away' ? Math.max(0, at.getTime() - new Date(last.at).getTime()) : null;
  const away = awayMs == null ? null : Math.round(awayMs / 60_000);
  // PRIORITY 1: a Green Lamp exit is always 퇴실. Check before the short
  // face-dropout debounce so it can never become 자리비움/외출 or trigger a reason prompt.
  if (awayMs != null && last && last.reason !== '그린램프 퇴실') {
    const t = new Date(last.at).getTime();
    const out = await one(`SELECT 1 FROM cafe_visits WHERE user_id=$1 AND left_at > $2 AND left_at <= now() LIMIT 1`, [userId, new Date(t - 2 * 60_000)]).catch(() => null);
    if (out) {
      // Persist only a valid away row with a 퇴실 marker. The cafe visit supplies
      // the explicit left event in seatLog/currentSeat; remove this false seated re-entry.
      await exec(`UPDATE kiosk_seat SET reason='그린램프 퇴실', detail='그린램프 퇴실' WHERE id=$1 AND user_id=$2 AND kind='away'`, [last.id, userId]);
      await exec(`DELETE FROM kiosk_seat WHERE id=$1 AND user_id=$2 AND kind='seated'`, [id, userId]);
      seatChanged(userId);
      // a step out of under 15 minutes (화장실) is not told
      if ((awayMs ?? 0) >= 15 * 60_000) await notify(userId, 'parents', { title: '독서실 퇴실', body: `${hm(at)} · 그린램프 퇴실`, tag: `seat-green-exit-${id}` }).catch(() => undefined);
      return { ok: true, away, awayId: null, newEntry: true, greenLampExit: true, kind: 'left' };
    }
  }
  // gone a moment is the camera losing the face, not a real absence: under 10 seconds in a break, 30 inside a 교시
  const breakAway = last ? new Date(new Date(last.at).getTime() + 9 * 3600e3).getUTCMinutes() >= 50 : false;
  if (awayMs != null && awayMs < (breakAway ? 10_000 : 30_000) && last) {
    await exec(`DELETE FROM kiosk_seat WHERE id=$1 AND user_id=$2 AND kind='away'`, [last.id, userId]);
    return { ok: true, away: null, awayId: null, transient: true };
  }
  // the parents hear only what is sure: 자리 비움 once it has lasted three minutes (still away then), and 착석 when
  // they were told of the 비움 (or it is the first sitting down of a stay); a face lost for a moment never reaches them
  if (state === 'away' && !config.isWorker) {
    const t = setTimeout(() => {
      void (async () => {
        const now = await one(`SELECT id FROM kiosk_seat WHERE user_id=$1 AND kind IN ('seated','away') ORDER BY at DESC LIMIT 1`, [userId]).catch(() => null);
        if (now?.id !== id) return;
        // at another seat or in 스퀘어 by 그린램프: studying there, nothing to tell as 자리 비움
        const { whereNow } = await import('../lib/greenlamp.js');
        const w = await whereNow(userId).catch(() => null);
        if (w?.place === 'square' || w?.place === 'other') {
          await exec(`UPDATE kiosk_seat SET reason=$2 WHERE id=$1 AND reason=''`, [id, w.place === 'square' ? '스퀘어' : '다른 좌석 이용']).catch(() => undefined);
          return;
        }
        await exec(`UPDATE kiosk_seat SET detail=CASE WHEN detail='' THEN 'told' ELSE detail END WHERE id=$1`, [id]).catch(() => undefined);
        await notify(userId, 'parents', { title: '자리 비움', body: `${hm(at)}부터`, tag: 'seat' }).catch(() => undefined);
      })();
    }, process.env.NODE_ENV === 'test' ? 10 : 3 * 60_000);
    t.unref?.();
  } else {
    const told = last?.kind === 'away' ? await one(`SELECT detail FROM kiosk_seat WHERE id=$1`, [last.id]).catch(() => null) : null;
    // Cron checks every minute on Workers. If the student returns just after the
    // three-minute threshold but before the next Cron tick, record the same away
    // notice here before the return notice (only if the away row was not suppressed).
    let awayWasTold = told?.detail === 'told';
    if (last?.kind === 'away' && last.reason === '' && awayMs != null && awayMs >= 3 * 60_000 && !awayWasTold) {
      const marked = await one(
        `UPDATE kiosk_seat SET detail='told'
         WHERE id=$1 AND reason='' AND detail=''
         RETURNING at`,
        [last.id],
      );
      if (marked) {
        awayWasTold = true;
        await notify(userId, 'parents', { title: '자리 비움', body: `${hm(new Date(marked.at))}부터`, tag: 'seat' }).catch(() => undefined);
      }
    }
    const first = !last || last.kind !== 'away' || Date.now() - new Date(last.at).getTime() > 2 * 3600e3;
    if (first || awayWasTold || (awayMs != null && awayMs >= 3 * 60_000)) {
      // where: the room and the seat (클래스룸1 C.S05)
      const { whereNow } = await import('../lib/greenlamp.js');
      const w = /** @type {any} */ (await whereNow(userId).catch(() => null));
      const spot = w ? [w.homeRoom || w.room, w.home || w.seat].filter(Boolean).join(' ') : '';
      await notify(userId, 'parents', { title: '자리 착석', body: [hm(at), spot, away != null && !first ? `${away}분 비웠어요` : ''].filter(Boolean).join(' · '), tag: 'seat' }).catch(() => undefined);
    }
  }
  // away while 그린램프 had the student at another seat or in 스퀘어: that was where they studied, nothing to ask
  if (awayMs != null && last) {
    const saved = await (await import('../lib/accounts.js')).getIntegration(userId, 'greenlamp').catch(() => null);
    const home = saved?.homeSeat ?? '';
    const moved = await one(`SELECT seat FROM greenlamp_seats WHERE user_id=$1 AND at BETWEEN $2 AND now() AND seat <> '' AND (seat ILIKE 'G%' OR ($3 <> '' AND seat <> $3)) ORDER BY at LIMIT 1`, [userId, new Date(new Date(last.at).getTime() - 60_000), home]).catch(() => null);
    if (moved) {
      await exec(`UPDATE kiosk_seat SET reason=$2 WHERE id=$1 AND reason=''`, [last.id, /^G/i.test(moved.seat) ? '스퀘어' : '다른 좌석 이용']);
      return { ok: true, away, awayId: null };
    }
  }
  // 15 minutes or less: keep the category as 자리비움, but still ask and save the student's reason.
  if (awayMs != null && last && awayMs <= 15 * 60 * 1000) {
    return { ok: true, away, awaySec: Math.round(awayMs / 1000), awayId: last.id, shortAbsence: true };
  }
  // Over 15 minutes and under 2 hours: always ask for the reason on return.
  // Lounge and Square are converted to seated by /kiosk/seat/reason.
  // Two full hours away is 퇴실.
  if (awayMs != null && last && awayMs >= 2 * 60 * 60 * 1000) {
    await exec(`UPDATE kiosk_seat SET reason='퇴실' WHERE id=$1 AND reason=''`, [last.id]);
    return { ok: true, away, awayId: null, newEntry: true };
  }
  return { ok: true, away, awayId: away != null ? last?.id ?? null : null };
}
/** Serialize face-state transitions per student across all API instances. */
export async function recordSeat(/** @type {string} */ userId, /** @type {'seated' | 'away'} */ state, test = false) {
  return withAdvisoryLock(`kiosk-seat:${userId}`, () => recordSeatUnlocked(userId, state, test));
}

/* 날씨 at the 독서실 (만촌): now and whether rain comes within a few hours, looked up at most every 15 minutes */
// 나갈 때 (학원·밥 약속), the same plan the notices use: when to go out (the latest break), when the way begins
router.get('/kiosk/outings', async (req, res) => {
  const userId = req.session.userId;
  const { todayKST } = await import('../lib/dates.js');
  const { busyForRange } = await import('./schedule.js');
  const { isOuting, leavePlan } = await import('../jobs/academy-leave.js');
  const { getUser, userSettings } = await import('../lib/accounts.js');
  const settings = userSettings(await getUser(userId));
  // the student's day (it runs past midnight until the reset hour); the kiosk may say which day it is on
  const reset = Number(settings.dayResetHour ?? 4);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date ?? '')) ? String(req.query.date) : todayKST(reset);
  const { days } = await busyForRange(userId, date, date, { external: false });
  const k = new Date(Date.now() + 9 * 3600e3);
  let nowMin = k.getUTCHours() * 60 + k.getUTCMinutes();
  if (req.query.date) nowMin = 0;
  else if (nowMin < reset * 60) nowMin += 1440;
  const list = (/** @type {any[]} */ (days)[0]?.blocks ?? []).filter((b) => isOuting(b) && b.end > nowMin);
  const out = [];
  for (const b of list) {
    const p = await leavePlan(b, settings);
    out.push({ id: b.id, title: b.title, start: b.start, end: b.end, location: b.location ?? '', meal: p.meal, go: p.go, leave: p.leave, lead: p.lead, how: p.how, walk: p.way?.walk ?? null });
  }
  res.json(out);
});
// 학원 가는 길 (도보·차), from the event's location or name
router.get('/kiosk/route', async (req, res) => {
  const to = String(req.query.to ?? '').slice(0, 120);
  const { routeTo, leadMinutes } = await import('../lib/route.js');
  const r = await routeTo(to).catch(() => null);
  if (!r) return res.json({ found: false });
  res.json({ found: true, ...r, lead: leadMinutes(r) });
});
router.get('/kiosk/weather', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { weatherNow } = await import('../lib/weather.js');
  res.json(await weatherNow().catch(() => null));
});

/* where the student is in the 독서실 now (그린램프 seat + the kiosk) */
/** last fresh 그린램프 look asked by a kiosk waiting for 복귀, per student (at most one every 10 seconds) */
const freshAt = new Map();
router.get('/kiosk/where', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { whereNow, glSeatNow, syncGreenlamp } = await import('../lib/greenlamp.js');
  if (req.query.fresh && Date.now() - (freshAt.get(req.session.userId) ?? 0) >= 10_000) {
    freshAt.set(req.session.userId, Date.now());
    const sync = syncGreenlamp(req.session.userId).catch(() => null);
    trackRequestTask(sync);
    await Promise.race([sync, new Promise((r) => setTimeout(r, 8000))]);
  }
  const [w, assigned] = await Promise.all([whereNow(req.session.userId), glSeatNow(req.session.userId).catch(() => false)]);
  res.json(w ? { ...w, assigned } : w);
});

router.post('/kiosk/seat', async (req, res) => {
  const { state } = parse(z.object({ state: z.enum(['seated', 'away']) }), req.body);
  // A kiosk seat is valid only while Green Lamp confirms the student has a seat.
  if (state === 'seated') { const { glSeatNow } = await import('../lib/greenlamp.js'); if (!(await glSeatNow(req.session.userId))) return res.json({ ok: true, ignored: true, away: null, awayId: null }); }
  const r = await recordSeat(req.session.userId, state);
  res.json(r);
});

/** Why the student was away (picked on the kiosk when coming back). */
router.post('/kiosk/seat/reason', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ id: z.string().uuid(), reason: zText(100).min(1, '사유를 골라 주세요.') }), req.body);
  const inside = ['라운지', '스퀘어'].includes(b.reason.trim());
  // 라운지·스퀘어는 독서실 건물 안의 학습 공간이므로 외출/자리 비움으로 집계하지 않는다.
  const row = await one(`UPDATE kiosk_seat SET reason=$3, kind=CASE WHEN $4 THEN 'seated' ELSE kind END
    WHERE id=$1 AND user_id=$2 AND kind='away' RETURNING at`, [b.id, userId, b.reason.trim(), inside]);
  if (!row) throw badRequest('그 기록을 찾을 수 없어요.');
  seatChanged(userId);
  await notify(userId, 'parents', { title: '자리 비움 사유', body: `${hm(new Date(row.at))} · ${b.reason.trim()}`, tag: `seat-why-${b.id}` });
  res.json({ ok: true });
});

/** 학원 time, yet the student is at the kiosk: the class ended early, or there was none. */
router.post('/kiosk/academy', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ title: zText(120), end: zText(5), answer: z.enum(['early', 'cancelled']) }), req.body);
  const now = new Date();
  const text = b.answer === 'early' ? `${b.title} 일찍 끝남 (${b.end} → ${hm(now)})` : `${b.title} 휴강`;
  await exec(`INSERT INTO kiosk_seat(id, user_id, kind, detail, reason) VALUES($1,$2,'academy',$3,$4)`, [uuid(), userId, text, b.answer]);
  seatChanged(userId);
  await notify(userId, 'parents', { title: b.answer === 'early' ? '학원 일찍 끝남' : '학원 휴강', body: `${text} · 독서실 도착 ${hm(now)}`, tag: `academy-${Date.now()}` });
  res.json({ ok: true });
});

/*
 * Parent camera watch state and the last JPEG live in Postgres so parent, kiosk and API requests
 * see the same stream across Render restarts and service instances.
 */
export async function startWatch(/** @type {string} */ userId, /** @type {string} */ by) {
  await exec(`INSERT INTO kiosk_camera_watch(user_id, expires_at, by_name, frame, frame_at)
    VALUES($1, now() + interval '45 seconds', $2, NULL, NULL)
    ON CONFLICT(user_id) DO UPDATE SET expires_at=EXCLUDED.expires_at, by_name=EXCLUDED.by_name, frame=NULL, frame_at=NULL`, [userId, by]);
}
export async function stopWatch(/** @type {string} */ userId) {
  await exec('DELETE FROM kiosk_camera_watch WHERE user_id=$1', [userId]);
}
export async function watchFrame(/** @type {string} */ userId) {
  return await one(`SELECT by_name AS "by", frame, (EXTRACT(EPOCH FROM frame_at) * 1000)::bigint AS at
    FROM kiosk_camera_watch WHERE user_id=$1 AND expires_at > now()`, [userId]) ?? null;
}
export async function seatedNow(/** @type {string} */ userId) {
  const current = await currentSeat(userId);
  return current?.kind === 'seated';
}
router.get('/kiosk/watch', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const w = await watchFrame(req.session.userId);
  res.json(w ? { watching: true, by: w.by } : { watching: false });
});
router.post('/kiosk/frame', smallUpload.single('frame'), async (req, res) => {
  const w = await watchFrame(req.session.userId);
  if (!w) return res.json({ watching: false });
  if (req.file && /^image\/jpeg$/.test(req.file.mimetype) && req.file.size < 400_000) {
    await exec('UPDATE kiosk_camera_watch SET frame=$2, frame_at=now() WHERE user_id=$1 AND expires_at > now()', [req.session.userId, req.file.buffer]);
  }
  res.json({ watching: true });
});

/* 학원 classes that ended today whose homework is not entered yet (asked on the kiosk at the 독서실) */
router.get('/kiosk/homework-due', async (req, res) => {
  const userId = req.session.userId;
  res.setHeader('Cache-Control', 'no-store');
  const { scanActions } = await import('./materials.js');
  const mats = await many(`SELECT DISTINCT m.id, m.title, m.kind, m.progress_unit, m.pages_done, m.pages_total
      FROM academy_homework_links l JOIN task_routines r ON r.id=l.routine_id AND r.user_id=l.user_id
      JOIN materials m ON m.user_id=l.user_id AND (m.id=r.material_id OR m.id = ANY(COALESCE(r.material_ids, ARRAY[]::uuid[]))
        OR EXISTS (SELECT 1 FROM tasks t WHERE t.user_id=l.user_id AND t.routine_id=r.id AND t.material_id=m.id))
     WHERE l.user_id=$1 AND m.status <> 'done'`, [userId]).catch(() => []);
  const nowRow = await one(`SELECT (now() AT TIME ZONE 'Asia/Seoul')::date::text AS today, to_char(now() AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS now, EXTRACT(DOW FROM now() AT TIME ZONE 'Asia/Seoul')::int AS dow`);
  if (!nowRow) return res.json([]);
  const out = [];
  // the study day turns at 4 a.m.: just after midnight, last evening's class is still today's
  const late = nowRow.now < '04:00';
  const yesterday = new Date(Date.parse(`${nowRow.today}T12:00:00Z`) - 86400e3).toISOString().slice(0, 10);
  const hws = await Promise.all(mats.map((m) => scanActions.homework(userId, m.id).catch(() => null)));
  for (const [i, m] of mats.entries()) {
    const hw = hws[i];
    if (!hw?.ask || !hw.prompt_key || !(hw.academy_date === nowRow.today || (late && hw.academy_date === yesterday))) continue;
    // once the class is over, or earlier when the student is already back at the desk (the class let out early)
    if (hw.academy_date === nowRow.today) {
      const end = await one(`SELECT to_char(MAX(end_time::time), 'HH24:MI') AS e FROM recurring_events WHERE user_id=$1 AND category='학원' AND title=$2 AND weekday=$3`, [userId, hw.academy_name, nowRow.dow]).catch(() => null);
      if (end?.e && end.e > nowRow.now) {
        const back = await one(`SELECT 1 FROM kiosk_seat WHERE user_id=$1 AND kind='seated' AND at > ((now() AT TIME ZONE 'Asia/Seoul')::date + $2::time) AT TIME ZONE 'Asia/Seoul'
            AND id = (SELECT id FROM kiosk_seat WHERE user_id=$1 ORDER BY at DESC LIMIT 1)`, [userId, hw.academy_start_time ?? '23:59']).catch(() => null);
        if (!back) continue;
      }
    }
    const from = Number(hw.series?.page_to ?? m.pages_done ?? 0) + 1;
    out.push({ material_id: m.id, title: m.title, academy: hw.academy_name, prompt_key: hw.prompt_key, from, total: m.pages_total ?? null, unit: m.progress_unit === 'round' ? '회' : '쪽' });
  }
  // a steady order, so the popup never jumps to another book on the next refresh
  out.sort((a, b) => String(a.prompt_key).localeCompare(String(b.prompt_key)) || String(a.title).localeCompare(String(b.title)) || a.material_id.localeCompare(b.material_id));
  res.json(out);
});

/* today's study, one line per sitting (what, from when, how long), for the kiosk's day report */
router.get('/kiosk/day-log', async (req, res) => {
  const { getUser, userSettings } = await import('../lib/accounts.js');
  const { withDefaults } = await import('./me.js');
  const { todayKST } = await import('../lib/dates.js');
  const settings = withDefaults(userSettings(await getUser(req.session.userId)));
  const today = todayKST(Number(settings.dayResetHour ?? 4));
  res.setHeader('Cache-Control', 'no-store');
  res.json(await many(`SELECT to_char(s.started_at AT TIME ZONE 'Asia/Seoul', 'HH24:MI') AS at, s.minutes, coalesce(nullif(s.subject,''), '') AS subject,
      coalesce(m.title, t.title, '') AS title
      FROM study_sessions s
      LEFT JOIN material_sessions ms ON ms.id = s.material_session_id
      LEFT JOIN materials m ON m.id = ms.material_id
      LEFT JOIN tasks t ON t.id = s.task_id
     WHERE s.user_id=$1 AND s.date=$2 ORDER BY s.started_at`, [req.session.userId, today]));
});

/* 학습 조언 (the day's end) and the morning's 오늘 */
router.get('/kiosk/advice', async (req, res) => { const { advice } = await import('../lib/coach.js'); res.setHeader('Cache-Control', 'no-store'); res.json(await advice(req.session.userId, req.query.mode === 'morning' ? 'morning' : 'night')); });
router.get('/kiosk/changes', async (req, res) => { const { changes } = await import('../lib/coach.js'); res.setHeader('Cache-Control', 'no-store'); res.json(await changes(req.session.userId)); });
router.get('/kiosk/morning', async (req, res) => { const { morning } = await import('../lib/coach.js'); res.setHeader('Cache-Control', 'no-store'); res.json(await morning(req.session.userId)); });

/* today's seat log for the student's own app (the same one the parents see) */
router.get('/kiosk/seat-log', async (req, res) => {
  const { getUser, userSettings } = await import('../lib/accounts.js');
  const { withDefaults } = await import('./me.js');
  const { todayKST } = await import('../lib/dates.js');
  const settings = withDefaults(userSettings(await getUser(req.session.userId)));
  const reset = Number(settings.dayResetHour ?? 4);
  const start = Date.parse(`${todayKST(reset)}T00:00:00+09:00`) + reset * 3600e3;
  res.setHeader('Cache-Control', 'no-store');
  // ?since=<version>: wake immediately on a seat change; otherwise reuse one held request for up to 15 seconds.
  const seatVersion = config.isWorker
    ? await waitLiveSequence(req.session.userId, Number(req.query.since) || 0, 5_000)
    : (await seatWait(req.session.userId, Number(req.query.since) || 0, 750), seatVer(req.session.userId));
  const [log, current] = await Promise.all([
    seatLog(req.session.userId, start, start + 86400e3),
    currentSeat(req.session.userId),
  ]);
  const { whereNow } = await import('../lib/greenlamp.js');
  const where = req.query.v ? await whereNow(req.session.userId).catch(() => null) : null;
  res.json(req.query.v ? { ver: seatVersion, log, current: loungeIfNotAtDesk(current, where), where } : log);
});

/** 'seated' held without a face while 그린램프 has the student in the lounge or 스퀘어: not at the desk. */
export function loungeIfNotAtDesk(/** @type {any} */ current, /** @type {any} */ where) {
  // 키오스크 사용 off: 그린램프's seat alone (a 클래스룸 seat is 착석)
  if (where?.kioskOn === false && where.place === 'desk') return { kind: 'seated', at: where.since ? hm(new Date(where.since)) : current?.at ?? '', reason: '', detail: '' };
  if (current?.kind !== 'seated' || !where) return current;
  if (where.place === 'lounge' || where.place === 'square') return { ...current, kind: 'away', reason: where.place === 'square' ? '스퀘어' : '라운지' };
  return current;
}

/** Today's seat log, for the parents' page. */
export async function seatLog(/** @type {string} */ userId, /** @type {number} */ dayStart, /** @type {number} */ dayEnd) {
  const rows = await many(`SELECT id, kind, at, reason, detail FROM kiosk_seat WHERE user_id=$1 AND at >= $2 AND at < $3`, [userId, new Date(dayStart), new Date(dayEnd)]);
  // leaving 독서실 by 그린램프's own count (퇴실) is part of the log too, so the
  // parents see it even when the kiosk did not notice
  const visits0 = await many(`SELECT entered_at, left_at FROM cafe_visits WHERE user_id=$1 AND left_at >= $2 AND left_at < $3`, [userId, new Date(dayStart), new Date(dayEnd)]).catch(() => []);
  // 좌석 이동 (no 퇴실): the visit 그린램프 ended at the move is not a 퇴실
  const { seatMoves, isMoveEnd } = await import('../lib/greenlamp.js');
  const moves = await seatMoves(userId, dayStart, dayEnd);
  const visits = visits0.filter((v) => !isMoveEnd(moves, new Date(v.left_at).getTime()));
  const out = rows.map((r) => ({ t: new Date(r.at).getTime(), kind: r.kind, reason: r.reason, detail: r.detail }));
  for (const v of visits) {
    const b = new Date(v.left_at).getTime();
    const matchedAway = out.find((r) => r.kind === 'away' && r.reason === '그린램프 퇴실' && Math.abs(r.t - b) <= 5 * 60_000);
    if (matchedAway) {
      matchedAway.t = b; matchedAway.kind = 'left'; matchedAway.reason = '그린램프 퇴실'; matchedAway.detail = '';
      continue;
    }
    if (out.some((r) => r.kind === 'left' && Math.abs(r.t - b) <= 5 * 60_000)) continue;
    // A Green Lamp-recorded exit is an explicit 퇴실 event, not a kiosk absence.
    // Do not reclassify it by elapsed minutes or a later re-entry.
    out.push({ t: b, kind: 'left', reason: '그린램프 퇴실', detail: '' });
  }
  // Sort first so an away marker can see the exact next Green Lamp exit event.
  out.sort((a, b) => a.t - b.t);
  // A Green Lamp exit always means 퇴실, regardless of how briefly the kiosk had marked away.
  // Otherwise: up to 15 minutes is 자리비움; longer is 퇴실.
  for (let i = 0; i < out.length; i++) {
    const r = out[i];
    if (r.kind !== 'away') continue;
    if (r.reason === '퇴실') { r.kind = 'left'; r.reason = '자리 비움 15분 넘음'; continue; }
    const next = out.slice(i + 1).find((x) => x.t > r.t);
    const until = next ? next.t : Date.now();
    const duration = Math.max(0, until - r.t);
    if (next?.kind === 'left' && next.reason === '그린램프 퇴실') {
      r.kind = 'left'; r.reason = '그린램프 퇴실'; continue;
    }
    r.kind = awayKind(duration);
    if (r.kind === 'left') r.reason = r.reason || '자리 비움 15분 넘음';
    else r.detail = r.reason || (next ? `${Math.round(duration / 60_000)}분 자리비움` : '자리비움 중');
  }
  // 자리 비움 and 퇴실 (or 외출, 학원) at the same time: the 퇴실 is what happened (the seat emptied because of it)
  const gone = out.filter((r) => r.kind === 'left' || r.kind === 'outing' || r.kind === 'academy').map((r) => r.t);
  const kept = out.filter((r) => r.kind !== 'away' || !gone.some((g) => r.t >= g - 5 * 60_000 && r.t <= g + 2 * 60_000));
  const order = (/** @type {string} */ k) => (k === 'away' ? 0 : k === 'seated' ? 1 : 2);
  const sorted = kept.sort((a, b) => a.t - b.t || order(a.kind) - order(b.kind));
  // Older duplicate face pings may already exist: show one seated row until a real away/exit transition.
  let lastPresence = null;
  const deduped = sorted.filter((r) => {
    if (r.kind === 'seated') {
      if (lastPresence === 'seated') return false;
      lastPresence = 'seated';
    } else if (['away', 'outing', 'left'].includes(r.kind)) {
      // 퇴실 again with no 착석 in between (the kiosk and 그린램프 both saw it, or the count repeated it): once
      if (lastPresence === 'left') return false;
      lastPresence = r.kind;
    }
    return true;
  });
  // where the student went, said in words:
  //   자리 비움 while 그린램프 still had them inside: 스퀘어 (a G seat), 다른 좌석, or 라운지 (their own seat kept)
  //   퇴실 / 외출 right before a 학원 class (starting within 45 minutes, or going on): 학원, with its name
  const looks = await many(`SELECT seat, at FROM greenlamp_seats WHERE user_id=$1 AND at < $3 AND at >= $2::timestamptz - interval '16 hours' ORDER BY at`, [userId, new Date(dayStart), new Date(dayEnd)]).catch(() => []);
  const seatAt = (/** @type {number} */ t) => { let s = ''; for (const l of looks) { if (new Date(l.at).getTime() <= t) s = String(l.seat || ''); else break; } return s; };
  const { whereNow } = await import('../lib/greenlamp.js');
  const home = String((await whereNow(userId).catch(() => null))?.home ?? '');
  const day = new Date(dayStart + 9 * 3600e3 + 12 * 3600e3).toISOString().slice(0, 10);
  const { busyForRange } = await import('./schedule.js');
  const busy = /** @type {any} */ (await busyForRange(userId, day, day, { external: false }).catch(() => ({ days: [] })));
  const academies = (busy.days?.[0]?.blocks ?? []).filter((/** @type {any} */ b) => b.kind !== 'task' && b.start != null && !b.cancelled && (b.category === '학원' || /학원|특강|클리닉/.test(String(b.title || ''))));
  const minOf = (/** @type {number} */ t) => { const k = new Date(t + 9 * 3600e3); return k.getUTCHours() * 60 + k.getUTCMinutes(); };
  for (const r of deduped) {
    const inside = (['away', 'outing', 'left'].includes(r.kind) && r.reason !== '그린램프 퇴실') ? seatAt(r.t + 60_000) : '';
    if (inside && !['스퀘어', '라운지', '다른 좌석 이용'].includes(r.reason)) {
      // still inside by 그린램프 (however long): not 외출
      const s = inside; r.kind = 'away';
      { const g = /^G/i.test(s); r.reason = g ? '스퀘어' : home && s.replace(/\s/g, '').toUpperCase() !== home.replace(/\s/g, '').toUpperCase() ? '다른 좌석 이용' : '라운지'; r.detail = g ? `스퀘어 ${s}` : r.reason === '라운지' ? '라운지' : s; }
    } else if ((r.kind === 'left' || r.kind === 'outing') && !inside) {
      const m = minOf(r.t);
      const a = academies.find((/** @type {any} */ b) => (b.start >= m && b.start - m <= 45) || (b.start <= m && (b.end ?? b.start) > m));
      if (a) { r.kind = 'academy'; r.detail = `학원 · ${String(a.title)}`; }
    }
  }
  return deduped.map((r) => ({ kind: r.kind, at: hm(new Date(r.t)), reason: r.reason, detail: r.detail }));
}

/** Latest persisted seat state, including a newer Green Lamp exit that supersedes a kiosk seat record. */
export async function currentSeat(/** @type {string} */ userId) {
  const [latest, lastCafeExit] = await Promise.all([
    one(`SELECT kind, at, reason, detail FROM kiosk_seat
      WHERE user_id=$1 AND kind IN ('seated','away') ORDER BY at DESC LIMIT 1`, [userId]),
    one(`SELECT left_at FROM cafe_visits WHERE user_id=$1 AND left_at IS NOT NULL ORDER BY left_at DESC LIMIT 1`, [userId]).catch(() => null),
  ]);
  const kioskAt = latest?.at ? new Date(latest.at).getTime() : 0;
  let cafeAt = lastCafeExit?.left_at ? new Date(lastCafeExit.left_at).getTime() : 0;
  // a 좌석 이동 ended that visit, not a 퇴실
  if (cafeAt) { const { seatMoves, isMoveEnd } = await import('../lib/greenlamp.js'); if (isMoveEnd(await seatMoves(userId, cafeAt - 3600e3, cafeAt + 600e3), cafeAt)) cafeAt = 0; }
  if (cafeAt > kioskAt) {
    return { kind: 'left', at: hm(new Date(cafeAt)), reason: '그린램프 퇴실', detail: '' };
  }
  if (latest?.kind === 'away' && latest.reason === '그린램프 퇴실') {
    return { ...latest, kind: 'left', reason: '그린램프 퇴실', at: hm(new Date(kioskAt)) };
  }
  if (latest?.kind === 'away') {
    const duration = Math.max(0, Date.now() - kioskAt);
    const kind = awayKind(duration);
    if (kind === 'away') return { ...latest, at: hm(new Date(kioskAt)) };
    // past 15 minutes: 퇴실, unless 그린램프 still has them inside (라운지·스퀘어, said by the caller)
    const { glSeatNow } = await import('../lib/greenlamp.js');
    if (await glSeatNow(userId).catch(() => false)) return { ...latest, at: hm(new Date(kioskAt)) };
    return { ...latest, kind, reason: latest.reason || '자리 비움 15분 넘음', at: hm(new Date(kioskAt)) };
  }
  return latest ? { ...latest, at: hm(new Date(latest.at)) } : null;
}
// A face in front of the kiosk; repeated pings extend one continuous visit.
router.post('/kiosk/seen', async (req, res) => {
  const userId = req.session.userId;
  if (quietHours()) return res.json({ ok: true, ignored: true });
  { const { glSeatNow } = await import('../lib/greenlamp.js'); if (!(await glSeatNow(userId))) return res.json({ ok: true, ignored: true }); }
  const open = await one(`UPDATE kiosk_seen SET last_at=now() WHERE id = (SELECT id FROM kiosk_seen WHERE user_id=$1 AND last_at > now() - interval '3 minutes' ORDER BY last_at DESC LIMIT 1) RETURNING id`, [userId]);
  if (!open) await exec(`INSERT INTO kiosk_seen(user_id, started_at, last_at) VALUES($1, now(), now())`, [userId]);
  res.json({ ok: true });
});
/**
 * The kiosk page put away for another app on the iPad (the camera stops then): the seat stays as it was and the
 * student counts as at the desk (the watch job keeps the stretch going) until the page is back, three hours at most.
 */
/**
 * 학원이 일찍 끝남: end today's class and notify the parents.
 * Existing task start times are preserved; an early finish never pulls another task forward.
 */
router.post('/kiosk/academy-early', async (req, res) => {
  const b = parse(z.object({ event_id: z.string().uuid() }), req.body);
  const userId = req.session.userId;
  const ev = await one(`SELECT id, title, start_time, end_time FROM recurring_events WHERE id=$1 AND user_id=$2 AND category='학원'`, [b.event_id, userId]);
  if (!ev) throw badRequest('학원을 찾을 수 없어요.');
  const { todayKST } = await import('../lib/dates.js');
  const today = todayKST();
  await exec(`INSERT INTO academy_early(user_id, date, event_id, ended_at) VALUES($1,$2,$3,now()) ON CONFLICT (user_id, date, event_id) DO UPDATE SET ended_at=now()`, [userId, today, ev.id]);
  const hmNow = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  void notify(userId, 'parents', { title: `학원 일찍 끝남 · ${ev.title}`, body: `${String(ev.end_time).slice(0, 5)} 끝 예정 · ${hmNow}에 끝나고 독서실로 왔어요.`, tag: `early-${ev.id}` }).catch(() => undefined);
  const { clearBusy } = await import('./schedule.js');
  clearBusy(userId);
  // Keep every task's assigned start_time unchanged. The newly free interval is free time.
  res.json({ ok: true, moved: 0 });
});
/** 늦게 시작: a task begun minutes after its time (the student sat down late); the parents hear it. */
router.post('/kiosk/late', async (req, res) => {
  const b = parse(z.object({ task_id: z.string().uuid(), minutes: z.number().int().min(1).max(600) }), req.body);
  const t = await one('SELECT title, start_time FROM tasks WHERE id=$1 AND user_id=$2', [b.task_id, req.session.userId]);
  if (!t) return res.json({ ok: false });
  void notify(req.session.userId, 'parents', { title: `늦게 시작 · ${t.title}`, body: `${t.start_time ?? ''} 계획 · ${b.minutes}분 늦게 시작했어요.`.trim(), tag: `late-start-${b.task_id}` }).catch(() => undefined);
  res.json({ ok: true });
});
router.post('/kiosk/hold', async (req, res) => {
  const on = Boolean(req.body?.on);
  const userId = req.session.userId;
  if (on) {
    await exec(`INSERT INTO kiosk_hold(user_id, since) VALUES($1, now()) ON CONFLICT (user_id) DO UPDATE SET since=now()`, [userId]);
    const { glSeatNow } = await import('../lib/greenlamp.js');
    if (!quietHours() && await glSeatNow(userId)) await keepSeen(userId);
  } else await exec('DELETE FROM kiosk_hold WHERE user_id=$1', [userId]);
  res.json({ ok: true });
});
/** The 독서실 stretch goes on (as if the face was seen just now). */
export async function keepSeen(/** @type {string} */ userId) {
  const open = await one(`UPDATE kiosk_seen SET last_at=now() WHERE id = (SELECT id FROM kiosk_seen WHERE user_id=$1 AND last_at > now() - interval '10 minutes' ORDER BY last_at DESC LIMIT 1) RETURNING id`, [userId]);
  if (!open) await exec(`INSERT INTO kiosk_seen(user_id, started_at, last_at) VALUES($1, now(), now())`, [userId]);
}
/** Run by the watch job: a held kiosk keeps the student at the desk. */
export async function keepHeld(/** @type {string} */ userId) {
  if (quietHours()) return;
  const h = await one(`SELECT since FROM kiosk_hold WHERE user_id=$1`, [userId]).catch(() => null);
  if (!h) return;
  // no seat at 그린램프 any more (gone out, 학원): the hold ends
  const { glSeatNow } = await import('../lib/greenlamp.js');
  if (Date.now() - new Date(h.since).getTime() > 3 * 3600e3 || !(await glSeatNow(userId))) { await exec('DELETE FROM kiosk_hold WHERE user_id=$1', [userId]); return; }
  await keepSeen(userId);
}
router.post('/kiosk/sitting/end', async (req, res) => {
  res.json({ minutes: await endSitting(req.session.userId) });
});

/** Close the open sitting (at its end time if that has passed) and keep it as a study session. */
export async function endSitting(/** @type {string} */ userId, now = Date.now()) {
  const s = await one(`DELETE FROM open_sittings WHERE user_id=$1 RETURNING task_id, subject, title, started_at, until`, [userId]);
  if (!s) return 0;
  const start = new Date(s.started_at).getTime();
  const cap = start + 6 * 3600_000;
  const end = Math.min(now, s.until ? new Date(s.until).getTime() : cap, cap);
  if (end - start < 60_000) return 0;
  const row = await recordStudySession(userId, { subject: s.subject || '', task_id: s.task_id, started_at: new Date(start).toISOString(), ended_at: new Date(end).toISOString(), mode: 'stopwatch' }).catch(() => null);
  return row ? Number(row.minutes) : 0;
}

/** Sittings whose time is up end by themselves (the watch job). */
export async function endDueSittings(/** @type {string} */ userId, now = Date.now()) {
  const s = await one(`SELECT until, started_at FROM open_sittings WHERE user_id=$1`, [userId]);
  if (!s) return 0;
  const due = s.until ? new Date(s.until).getTime() : new Date(s.started_at).getTime() + 6 * 3600_000;
  return now >= due ? endSitting(userId, now) : 0;
}

/** 집중도 at a task's end (or a book's sitting): 1–5, with when it ran, to find the hours focus goes best. */
router.post('/focus', async (req, res) => {
  const b = parse(z.object({ task_id: z.string().uuid().nullish(), title: zText(200).optional(), started_at: z.string().max(40).nullish(), minutes: z.number().int().min(1).max(600).nullish(), rating: z.number().int().min(1).max(5) }), req.body);
  const userId = req.session.userId;
  let started = b.started_at && !Number.isNaN(Date.parse(b.started_at)) ? new Date(b.started_at) : null;
  let title = b.title ?? '';
  if (b.task_id) {
    const t = await one(`SELECT title, duration_minutes, (due_date::text || ' ' || start_time) AS at FROM tasks WHERE id=$1 AND user_id=$2`, [b.task_id, userId]);
    if (t) {
      title ||= t.title;
      if (!started && t.at && /\d{2}:\d{2}/.test(String(t.at))) {
        const at = new Date(`${String(t.at).slice(0, 16).replace(' ', 'T')}:00+09:00`);
        if (at.getTime() < Date.now()) started = at;
      }
      if (!started) started = new Date(Date.now() - Number(t.duration_minutes || 30) * 60000);
    }
  }
  if (!started) started = new Date(Date.now() - (b.minutes ?? 30) * 60000);
  // never longer than five hours back
  if (Date.now() - started.getTime() > 5 * 3600e3) started = new Date(Date.now() - (b.minutes ?? 60) * 60000);
  await exec('INSERT INTO task_focus(user_id, task_id, title, started_at, rating) VALUES($1,$2,$3,$4,$5)', [userId, b.task_id ?? null, title, started.toISOString(), b.rating]);
  res.json({ ok: true });
});
router.get('/focus/hours', async (req, res) => {
  const { focusHours } = await import('../lib/focusHours.js');
  res.json(await focusHours(req.session.userId));
});

export default router;
