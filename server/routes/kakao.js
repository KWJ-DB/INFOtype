// @ts-check
import { Router } from 'express';
import { config } from '../config.js';
import { many } from '../db/pool.js';
import { deleteIntegration, getIntegration, saveIntegration } from '../lib/accounts.js';
import { randomToken } from '../lib/crypto.js';
import { addDays, mondayOf, todayKST } from '../lib/dates.js';
import { badRequest, unavailable, upstream } from '../lib/errors.js';
import { parse, z } from '../lib/validate.js';
import { busyForRange } from './schedule.js';
import { academicEvents } from './school.js';
import { nextSchoolDay, suppliesFor } from './daily.js';
import { ensureRoutineTasks } from '../lib/routines.js';
import { sendLimiter } from '../middleware.js';

const router = Router();
export const kakaoCallback = Router();

function requireKakao() {
  if (!config.kakao.restKey) throw unavailable('카카오 연동이 아직 설정되지 않았어요. (KAKAO_REST_API_KEY)');
}

router.get('/kakao/start', (req, res) => {
  requireKakao();
  const state = randomToken(24);
  req.session.oauthState = { provider: 'kakao', state };
  const u = new URL('https://kauth.kakao.com/oauth/authorize');
  u.search = new URLSearchParams({ client_id: config.kakao.restKey, redirect_uri: config.kakao.redirect, response_type: 'code', scope: 'talk_message', state }).toString();
  res.json({ url: u.toString() });
});

kakaoCallback.get('/kakao/callback', async (req, res) => {
  const expected = req.session.oauthState;
  delete req.session.oauthState;
  if (!req.session.userId) return res.redirect('/?error=login');
  if (!expected || expected.provider !== 'kakao' || req.query.state !== expected.state || !req.query.code) return res.redirect('/settings/connections?error=kakao');
  const params = { grant_type: 'authorization_code', client_id: config.kakao.restKey, redirect_uri: config.kakao.redirect, code: String(req.query.code), ...(config.kakao.clientSecret ? { client_secret: config.kakao.clientSecret } : {}) };
  const r = await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
  const tokens = await r.json();
  if (!r.ok) return res.redirect('/settings/connections?error=kakao');
  await saveIntegration(req.session.userId, 'kakao', { ...tokens, expires_at: Date.now() + Number(tokens.expires_in || 0) * 1000 });
  res.redirect('/settings/connections?connected=kakao');
});

async function accessToken(/** @type {string} */ userId, force = false) {
  let tokens = await getIntegration(userId, 'kakao');
  if (!tokens) throw badRequest('카카오톡을 먼저 연결해 주세요.');
  if ((force || (tokens.expires_at && tokens.expires_at < Date.now() + 60_000)) && tokens.refresh_token) {
    const params = { grant_type: 'refresh_token', client_id: config.kakao.restKey, refresh_token: tokens.refresh_token, ...(config.kakao.clientSecret ? { client_secret: config.kakao.clientSecret } : {}) };
    const r = await fetch('https://kauth.kakao.com/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });
    if (r.ok) {
      const fresh = await r.json();
      tokens = { ...tokens, ...fresh, expires_at: Date.now() + Number(fresh.expires_in || 0) * 1000 };
      await saveIntegration(userId, 'kakao', tokens);
    }
  }
  return tokens.access_token;
}

/** Send a text message to the user's own KakaoTalk "나와의 채팅". */
/** A page of the site to open from the message ("/assessments/…"); anything else falls back to the home page. */
export function siteLink(/** @type {string | undefined} */ path) {
  const p = typeof path === 'string' && /^\/(?!\/)[\w\-./?=&%]*$/.test(path) ? path : '/';
  return `${config.baseUrl}${p}`;
}

/** The KakaoTalk button opens a small page that moves the visit to Safari (passkeys do not work in KakaoTalk's browser). */
export function memoLink(/** @type {string | undefined} */ path) {
  return `${config.baseUrl}/open?to=${encodeURIComponent(siteLink(path).replace(config.baseUrl, '') || '/')}`;
}

/** Kakao's default text template holds at most 200 characters, so longer texts go out as several messages. */
export const KAKAO_TEXT_MAX = 200;
export function splitForKakao(/** @type {string} */ text, max = KAKAO_TEXT_MAX - 10) {
  // Whole sections (a heading with its lines) stay together whenever they fit.
  const sections = String(text).split(/\n{2,}/);
  if (sections.every((x) => x.length <= max)) {
    /** @type {string[]} */
    const packed = [];
    for (const sec of sections) {
      const last = packed[packed.length - 1];
      if (last != null && last.length + 2 + sec.length <= max) packed[packed.length - 1] = `${last}\n\n${sec}`;
      else packed.push(sec);
    }
    return packed;
  }
  return splitLines(text, max);
}
function splitLines(/** @type {string} */ text, /** @type {number} */ max) {
  /** @type {string[]} */
  const out = [];
  let cur = '';
  for (const line of String(text).split('\n')) {
    let rest = line;
    while (rest.length > max) {
      if (cur) { out.push(cur); cur = ''; }
      out.push(rest.slice(0, max));
      rest = rest.slice(max);
    }
    const next = cur ? `${cur}\n${rest}` : rest;
    if (next.length > max) { out.push(cur); cur = rest; } else cur = next;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Send to my own KakaoTalk (나와의 채팅). The last message is a button that opens the page in INFOtype.
 * (The site domain must be registered in the Kakao app: 플랫폼 → Web.)
 */
export async function sendKakaoMemo(/** @type {string} */ userId, /** @type {string} */ text, /** @type {string | undefined} */ path = '/') {
  let token = await accessToken(userId);
  const url = memoLink(path);
  // Every part carries the same "open" button, so nothing has to be pressed to read on.
  for (const part of splitForKakao(text)) {
    const template = { object_type: 'text', text: part, link: { web_url: url, mobile_web_url: url }, button_title: 'INFOtype 열기' };
    const send = () => fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
      body: new URLSearchParams({ template_object: JSON.stringify(template) }),
    });
    let r = await send();
    // The sign-in ran out early: renew it once and try again.
    if (r.status === 401) { token = await accessToken(userId, true); r = await send(); }
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      throw upstream(data.msg ? `카카오톡 전송 실패: ${data.msg}` : '카카오톡 메시지를 보내지 못했어요.');
    }
  }
}

/** A to-do that is really still to do: not crossed out, not a "숙제 없음" marker, not a bare book slot with no pages. */
const OPEN_TASK = `completed=false AND NOT dropped AND title NOT LIKE '% 숙제 없음'
  AND NOT (routine_id IS NOT NULL AND material_id IS NOT NULL AND material_page_to IS NULL
    AND NOT EXISTS (SELECT 1 FROM material_homework_prompts h WHERE h.user_id=tasks.user_id AND h.task_id=tasks.id))`;

const hm = (/** @type {number} */ m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Everything I need to know about tomorrow (evening message) or today (morning message), in plain lines. */
export async function dailySummary(/** @type {string} */ userId, /** @type {'tomorrow' | 'today'} */ which = 'tomorrow') {
  await ensureRoutineTasks(userId).catch(() => 0);
  await import('./materials.js').then((m) => m.ensureMaterialTasks(userId)).catch(() => 0);
  const today = todayKST();
  const tomorrow = which === 'today' ? today : addDays(today, 1);
  const [tasks, deadlines, sessions, academic, day] = await Promise.all([
    many(`SELECT DISTINCT ON (title) title, start_time, duration_minutes FROM tasks WHERE user_id=$1 AND due_date=$2 AND ${OPEN_TASK} ORDER BY title, start_time NULLS LAST`, [userId, tomorrow])
      .then((l) => l.sort((a, b) => String(a.start_time ?? '99').localeCompare(String(b.start_time ?? '99')))),
    many(`SELECT title, subject, deadline FROM assessments WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2 AND $3 ORDER BY deadline`, [userId, today, addDays(today, 7)]),
    many(
      `SELECT a.title, a.subject, s.session_no, s.period FROM assessment_sessions s JOIN assessments a ON a.id=s.assessment_id
       WHERE s.user_id=$1 AND s.date=$2 AND NOT s.done ORDER BY s.period NULLS LAST`,
      [userId, tomorrow],
    ),
    academicEvents(userId, tomorrow, tomorrow).catch(() => []),
    busyForRange(userId, tomorrow, tomorrow, { external: true }).then((r) => r.days[0]).catch(() => null),
  ]);
  const label = which === 'today' ? '오늘' : '내일';
  const lines = [`${label}(${tomorrow.slice(5).replace('-', '/')}) 정리`];

  if (academic.length) {
    lines.push('', '학사일정');
    for (const e of academic) lines.push(`· ${e.title}${e.holiday ? ' (휴업·공휴)' : ''}`);
  }

  const lessons = (day?.blocks ?? []).filter((b) => b.kind === 'lesson').sort((a, b) => (a.period ?? 0) - (b.period ?? 0));
  if (lessons.length) {
    lines.push('', '시간표');
    for (const l of lessons) {
      const note = l.cancelled ? ' (휴강)' : l.changed ? (l.was ? ` (변경: ${l.was}→${l.title})` : ' (추가)') : '';
      lines.push(`· ${l.period ?? ''}교시 ${l.title}${note}`);
    }
    for (const r of (day?.timetableChanges ?? []).filter((c) => c.type === 'removed')) lines.push(`· ${r.period}교시 ${r.was} 없음 (변경)`);
  }

  const events = (day?.blocks ?? []).filter((b) => b.kind === 'recurring' || b.kind === 'change' || b.kind === 'external');
  const allDay = (day?.allDay ?? []).filter((b) => b.kind === 'change' || b.kind === 'external');
  if (events.length || allDay.length) {
    lines.push('', '일정');
    for (const b of events.sort((x, y) => (x.start ?? 0) - (y.start ?? 0))) {
      const at = b.start != null ? `${hm(b.start)}${b.end != null ? `~${hm(b.end)}` : ''} ` : '';
      lines.push(`· ${at}${b.title}`);
    }
    for (const b of allDay) lines.push(`· 종일 ${b.title}`);
  }

  if (tasks.length) {
    lines.push('', '할 일');
    for (const t of tasks.slice(0, 10)) lines.push(`· ${t.start_time ? `${t.start_time} ` : ''}${t.title}`);
  }

  if (sessions.length) {
    lines.push('', '수행평가 차시');
    for (const x of sessions) lines.push(`· ${x.period ? `${x.period}교시 ` : ''}${x.subject ? `${x.subject} ` : ''}${x.title} ${x.session_no}차시`);
  }

  // 자료함: how much of each book or printout with a target date to do that day.
  const mats = await many(
    `SELECT m.title, m.pages_total, m.pages_done, m.progress_unit, m.target_date::text AS target_date,
            (SELECT count(*)::int FROM material_units u WHERE u.material_id=m.id) AS units_total,
            (SELECT count(*)::int FROM material_units u WHERE u.material_id=m.id AND u.done) AS units_done
       FROM materials m WHERE m.user_id=$1 AND m.target_date IS NOT NULL AND m.status NOT IN ('done','filed') ORDER BY m.target_date LIMIT 8`,
    [userId],
  ).catch(() => []);
  const share = mats.map((m) => {
    const byUnits = !m.pages_total && m.units_total > 0;
    const left = byUnits ? m.units_total - m.units_done : (m.pages_total ?? 0) - (m.pages_done ?? 0);
    if (!(byUnits || m.pages_total) || left <= 0) return null;
    const days = Math.max(1, Math.round((Date.parse(m.target_date) - Date.parse(tomorrow)) / 86400000) + 1);
    const unit = byUnits ? '단원' : m.progress_unit === 'round' ? '회' : '쪽';
    return `· ${m.title} ${Math.ceil(left / days)}${unit} (${m.target_date < tomorrow ? '목표일 지남' : days === 1 ? '목표일' : `D-${days - 1}`})`;
  }).filter(Boolean);
  if (share.length) {
    lines.push('', '자료 분량');
    lines.push(.../** @type {string[]} */ (share));
  }

  if (deadlines.length) {
    lines.push('', '다가오는 마감');
    for (const a of deadlines.slice(0, 6)) lines.push(`· ${a.deadline.slice(5).replace('-', '/')} ${a.subject ? `${a.subject} ` : ''}${a.title}`);
  }

  if (lines.length === 1) lines.push('', `${label}은 등록된 일정이 없어요.`);
  return lines.join('\n');
}

router.post('/kakao/test', sendLimiter, async (req, res) => {
  await sendKakaoMemo(req.session.userId, await dailySummary(req.session.userId), '/');
  res.json({ ok: true });
});

router.post('/kakao/send', sendLimiter, async (req, res) => {
  const { text, path } = parse(
    z.object({ text: z.string().trim().min(1, '보낼 내용을 입력해 주세요.').max(900, '900자 이하로 줄여 주세요.'), path: z.string().max(200).optional() }),
    req.body,
  );
  await sendKakaoMemo(req.session.userId, text, path);
  res.json({ ok: true });
});

router.delete('/kakao', async (req, res) => {
  await deleteIntegration(req.session.userId, 'kakao');
  res.json({ ok: true });
});

export default router;

const md = (/** @type {string} */ d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** Evening heads-up about what is due tomorrow. Null when there is nothing to warn about. */
export async function deadlineSummary(/** @type {string} */ userId) {
  const today = todayKST();
  const tomorrow = addDays(today, 1);
  const [tasks, assessments, sessions] = await Promise.all([
    many(`SELECT title FROM (SELECT DISTINCT ON (title) title, due_date, start_time FROM tasks WHERE user_id=$1 AND ${OPEN_TASK} AND due_date BETWEEN $2 AND $3 ORDER BY title, due_date) x ORDER BY due_date, start_time NULLS LAST`, [userId, today, tomorrow]),
    many(`SELECT title, subject, deadline FROM assessments WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2 AND $3 ORDER BY deadline`, [userId, today, addDays(today, 2)]),
    many(
      `SELECT a.title, a.subject, s.session_no FROM assessment_sessions s JOIN assessments a ON a.id=s.assessment_id
       WHERE s.user_id=$1 AND s.date=$2 AND NOT s.done ORDER BY s.period NULLS LAST`,
      [userId, tomorrow],
    ),
  ]);
  const bring = (await suppliesFor(userId, nextSchoolDay(today)).catch(() => /** @type {{ id: string; title: string; subject: string; packed: boolean }[]} */ ([]))).filter((x) => !x.packed);
  if (!tasks.length && !assessments.length && !sessions.length && !bring.length) return null;
  const lines = ['내일 전에 챙길 것'];
  if (bring.length) {
    lines.push('', '준비물');
    for (const x of bring) lines.push(`· ${x.title}${x.subject ? ` (${x.subject})` : ''}`);
  }
  if (assessments.length) {
    lines.push('', '수행평가·시험 마감');
    for (const a of assessments) lines.push(`· ${md(a.deadline)} ${a.subject ? `${a.subject} ` : ''}${a.title}`);
  }
  if (sessions.length) {
    lines.push('', '내일 수행평가 차시');
    for (const x of sessions) lines.push(`· ${x.subject ? `${x.subject} ` : ''}${x.title} ${x.session_no}차시`);
  }
  if (tasks.length) {
    lines.push('', '아직 안 끝낸 할 일');
    for (const t of tasks.slice(0, 8)) lines.push(`· ${t.title}`);
    if (tasks.length > 8) lines.push(`· 외 ${tasks.length - 8}개`);
  }
  return lines.join('\n');
}

/** Sunday-night recap of the week and what is coming next week. */
export async function weeklySummary(/** @type {string} */ userId) {
  const today = todayKST();
  const monday = mondayOf(today);
  const sunday = addDays(monday, 6);
  const nextEnd = addDays(sunday, 7);
  const [study, tasks, due, ddays] = await Promise.all([
    many('SELECT date::text AS date, sum(minutes)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY date ORDER BY date', [userId, monday, sunday]),
    many('SELECT completed FROM tasks WHERE user_id=$1 AND due_date BETWEEN $2 AND $3', [userId, monday, sunday]),
    many(`SELECT title, subject, deadline FROM assessments WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2 AND $3 ORDER BY deadline`, [userId, addDays(sunday, 1), nextEnd]),
    many('SELECT title, date::text AS date FROM ddays WHERE user_id=$1 AND date >= $2 ORDER BY date LIMIT 2', [userId, today]),
  ]);
  const total = study.reduce((n, r) => n + r.minutes, 0);
  const done = tasks.filter((t) => t.completed).length;
  const fmt = (/** @type {number} */ m) => (m >= 60 ? `${Math.floor(m / 60)}시간${m % 60 ? ` ${m % 60}분` : ''}` : `${m}분`);
  const lines = ['이번 주 정리', '', `· 공부 ${fmt(total)}${study.length ? ` (${study.length}일)` : ''}`, `· 끝낸 할 일 ${done}/${tasks.length}`];
  // Time by subject, and how far each book got this week (자료함).
  const [bySubject, mats, plans] = await Promise.all([
    many('SELECT subject, sum(minutes)::int AS minutes FROM study_sessions WHERE user_id=$1 AND date BETWEEN $2 AND $3 GROUP BY subject ORDER BY 2 DESC LIMIT 5', [userId, monday, sunday]).catch(() => []),
    many(
      `SELECT m.title, m.progress_unit, sum(COALESCE(s.minutes,0))::int AS minutes, sum(GREATEST(0, COALESCE(s.page_to,0) - COALESCE(s.page_from,0)))::int AS moved
         FROM material_sessions s JOIN materials m ON m.id=s.material_id
        WHERE s.user_id=$1 AND s.ended_at IS NOT NULL AND (s.started_at AT TIME ZONE 'Asia/Seoul')::date BETWEEN $2 AND $3
        GROUP BY m.id, m.title, m.progress_unit ORDER BY 3 DESC LIMIT 5`,
      [userId, monday, sunday],
    ).catch(() => []),
    import('./materials.js').then((m) => m.todayPlans(userId)).catch(() => ({ items: [] })),
  ]);
  if (bySubject.length) {
    lines.push('', '과목별');
    for (const r of bySubject) if (r.minutes > 0) lines.push(`· ${r.subject || '기타'} ${fmt(r.minutes)}`);
  }
  if (mats.length) {
    lines.push('', '자료 진도');
    for (const r of mats) lines.push(`· ${r.title} ${r.moved ? `+${r.moved}${r.progress_unit === 'round' ? '회' : '쪽'} · ` : ''}${fmt(r.minutes)}`);
  }
  const behind = /** @type {any[]} */ (/** @type {any} */ (plans).items ?? []).filter((x) => x.plan.late || (x.plan.daysLeft != null && x.plan.daysLeft <= 7));
  if (behind.length) {
    lines.push('', '다음 주 분량');
    for (const x of behind.slice(0, 5)) lines.push(`· ${x.title} 하루 ${x.plan.perDay}${x.plan.unit}${x.plan.late ? ' (목표일 지남)' : ` (D-${(x.plan.daysLeft ?? 1) - 1})`}`);
  }
  if (due.length) {
    lines.push('', '다음 주 마감');
    for (const a of due.slice(0, 6)) lines.push(`· ${md(a.deadline)} ${a.subject ? `${a.subject} ` : ''}${a.title}`);
  }
  if (ddays.length) {
    lines.push('');
    for (const d of ddays) {
      const left = Math.round((Date.parse(d.date) - Date.parse(today)) / 86400000);
      lines.push(`· ${d.title} D-${left}`);
    }
  }
  return lines.join('\n');
}
