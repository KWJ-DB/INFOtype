// @ts-check
import { Router } from 'express';
import { config } from '../config.js';
import { many } from '../db/pool.js';
import { deleteIntegration, getIntegration, saveIntegration } from '../lib/accounts.js';
import { randomToken } from '../lib/crypto.js';
import { addDays, todayKST } from '../lib/dates.js';
import { badRequest, unavailable, upstream } from '../lib/errors.js';
import { parse, z } from '../lib/validate.js';
import { busyForRange } from './schedule.js';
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

async function accessToken(/** @type {string} */ userId) {
  let tokens = await getIntegration(userId, 'kakao');
  if (!tokens) throw badRequest('카카오톡을 먼저 연결해 주세요.');
  if (tokens.expires_at && tokens.expires_at < Date.now() + 60_000 && tokens.refresh_token) {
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

/**
 * Send to my own KakaoTalk (나와의 채팅). The message carries a button and the address itself, so it
 * opens the right page in INFOtype. (The site domain must be registered in the Kakao app: 플랫폼 → Web.)
 */
export async function sendKakaoMemo(/** @type {string} */ userId, /** @type {string} */ text, /** @type {string | undefined} */ path = '/') {
  const token = await accessToken(userId);
  const url = siteLink(path);
  const footer = `\n\n바로가기 ${url}`;
  const template = { object_type: 'text', text: text.slice(0, 1000 - footer.length) + footer, link: { web_url: url, mobile_web_url: url }, button_title: 'INFOtype에서 보기' };
  const r = await fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: new URLSearchParams({ template_object: JSON.stringify(template) }),
  });
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw upstream(data.msg ? `카카오톡 전송 실패: ${data.msg}` : '카카오톡 메시지를 보내지 못했어요.');
  }
}

/** Tomorrow's summary used for the daily reminder. */
export async function dailySummary(/** @type {string} */ userId) {
  const today = todayKST();
  const tomorrow = addDays(today, 1);
  const [tasks, deadlines] = await Promise.all([
    many('SELECT title, start_time, duration_minutes FROM tasks WHERE user_id=$1 AND due_date=$2 AND completed=false ORDER BY start_time NULLS LAST', [userId, tomorrow]),
    many(`SELECT title, subject, deadline FROM assessments WHERE user_id=$1 AND status<>'submitted' AND deadline BETWEEN $2 AND $3 ORDER BY deadline`, [userId, today, addDays(today, 7)]),
  ]);
  const lines = [`INFOtype · 내일(${tomorrow.slice(5).replace('-', '/')}) 미리보기`];
  const day = (await busyForRange(userId, tomorrow, tomorrow, { external: false }).catch(() => null))?.days[0];
  if (day?.timetableChanges.length) {
    lines.push('', '바뀐 시간표');
    for (const c of day.timetableChanges) {
      lines.push(`· ${c.period}교시 ${c.type === 'removed' ? `${c.was} 없음` : c.was ? `${c.was} → ${c.subject}` : `${c.subject} 추가`}`);
    }
  }
  const sessions = await many(
    `SELECT a.title, a.subject, s.session_no, s.period FROM assessment_sessions s JOIN assessments a ON a.id=s.assessment_id
     WHERE s.user_id=$1 AND s.date=$2 AND NOT s.done ORDER BY s.period NULLS LAST`,
    [userId, tomorrow],
  );
  if (sessions.length) {
    lines.push('', '수행평가 차시');
    for (const x of sessions) lines.push(`· ${x.period ? `${x.period}교시 ` : ''}${x.subject ? `${x.subject} ` : ''}${x.title} ${x.session_no}차시`);
  }
  if (tasks.length) {
    lines.push('', '할 일');
    for (const t of tasks.slice(0, 10)) lines.push(`· ${t.start_time ? `${t.start_time} ` : ''}${t.title}`);
  } else lines.push('', '내일 등록된 할 일이 없어요.');
  if (deadlines.length) {
    lines.push('', '다가오는 마감');
    for (const a of deadlines.slice(0, 6)) lines.push(`· ${a.deadline.slice(5).replace('-', '/')} ${a.subject ? `${a.subject} ` : ''}${a.title}`);
  }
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
