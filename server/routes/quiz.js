/**
 * 개념 응용 시험지: photos of the student's concept notes go to Claude, which reads them and writes a test that applies
 * the concepts (객관식 5지선다, 단답·빈칸, 서술형) with an answer key and explanations, to print and solve.
 * Free: Google Gemini (GEMINI_API_KEY, the free tier from Google AI Studio); ANTHROPIC_API_KEY works too.
 */
import { Router } from 'express';
import { z } from 'zod';
import { many, one, exec } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound, upstream } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

const router = Router();
const CLAUDE_MODEL = process.env.QUIZ_MODEL || 'claude-sonnet-5-5';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-flash-latest';

const zMake = z.object({
  images: z.array(z.string().regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/)).min(1).max(8),
  subject: z.string().trim().max(30).default(''),
  mc: z.number().int().min(0).max(30).default(10),
  short: z.number().int().min(0).max(20).default(5),
  essay: z.number().int().min(0).max(10).default(2),
  level: z.enum(['basic', 'normal', 'hard']).default('normal'),
});

const PROMPT = (/** @type {z.infer<typeof zMake>} */ o) => `너는 한국 고등학교 전국연합학력평가·수능 출제 위원이야. 첨부한 사진은 학생이 직접 쓴 개념 필기야.
목표: 이 시험지를 풀고 해설까지 보면 필기의 개념을 빠짐없이 완벽하게 외우게 되는 것.
1. 필기에서 개념·용어·정의·공식·조건·예외·비교 포인트를 하나도 빠뜨리지 말고 모두 읽어 내. 글씨가 흐려 확실하지 않은 내용은 쓰지 마.
2. 읽어 낸 개념이 전부 최소 한 문제 이상에 나오게 해. 핵심 개념은 다른 각도(정의 / 적용 / 비교 / 반례)로 두 번 이상 나오게 해.
3. 모의고사 형식으로 내: "다음 중 옳은 것은?", "옳지 않은 것은?", <보기>의 ㄱ·ㄴ·ㄷ 중 옳은 것만을 고른 합답형, 자료·상황 제시형. 단순 암기 확인보다 개념을 새 상황에 적용해야 풀리게.
4. 문제 수: 객관식 5지선다 ${o.mc}개, 단답·빈칸 ${o.short}개, 서술형 ${o.essay}개. 난이도: ${o.level === 'basic' ? '기본' : o.level === 'hard' ? '상 (고난도 3점 포함)' : '중'}.${o.subject ? ` 과목: ${o.subject}.` : ''} 각 문항에 배점(2 또는 3, 서술형은 4~6)을 붙여.
5. 객관식은 정답이 정확히 하나, 오답 선지는 학생이 헷갈리는 오개념으로. 정답 번호가 고르게 퍼지게.
6. 해설은 왜 맞는지, 오답 선지가 왜 틀렸는지, 그리고 외워야 할 핵심 한 줄을 적어. 서술형은 채점 요소를 적어.
7. 마지막에 summary로 필기 개념을 시험 직전 암기용 한 줄 정리로 빠짐없이 적어.
8. 수식은 일반 텍스트로 (x^2, √, ≤ 같은 기호). <보기>는 문제 본문 안에 줄바꿈으로 "<보기>\nㄱ. …\nㄴ. …\nㄷ. …"처럼 넣어.
JSON 하나만 출력해. 설명 문장, 코드 블록 표시 없이:
{"title":"시험지 제목","subject":"과목","concepts":["필기에서 읽은 개념", ...],"summary":["암기용 한 줄 정리", ...],
 "questions":[{"type":"mc","q":"문제","choices":["…","…","…","…","…"],"answer":3,"points":2,"explain":"해설","concept":"관련 개념"},
              {"type":"short","q":"문제 (빈칸은 ____)","answer":"정답","points":2,"explain":"해설","concept":"관련 개념"},
              {"type":"essay","q":"문제","answer":"모범 답안","rubric":["채점 요소", ...],"points":5,"explain":"해설","concept":"관련 개념"}]}
choices에는 번호 기호(①) 없이 내용만 넣어.`;

const zQuiz = z.object({
  title: z.string().max(120),
  subject: z.string().max(40).optional().default(''),
  concepts: z.array(z.string().max(200)).max(80).default([]),
  summary: z.array(z.string().max(300)).max(80).default([]),
  questions: z.array(z.object({
    type: z.enum(['mc', 'short', 'essay']),
    q: z.string().max(3000),
    choices: z.array(z.string().max(600)).length(5).optional(),
    answer: z.union([z.number(), z.string()]),
    rubric: z.array(z.string().max(300)).max(10).optional(),
    points: z.number().int().min(1).max(10).optional(),
    explain: z.string().max(3000).default(''),
    concept: z.string().max(200).default(''),
  })).min(1).max(60),
});

/** The model's reply text for the photos and the prompt: Gemini (free) when its key is set, else Claude. */
async function ask(/** @type {string[]} */ images, /** @type {string} */ prompt) {
  const parts = images.map((d) => { const m = /^data:(image\/\w+);base64,(.+)$/.exec(d); return { mime: String(m?.[1]), data: String(m?.[2]) }; });
  const gem = process.env.GEMINI_API_KEY, claude = process.env.ANTHROPIC_API_KEY;
  if (!gem && !claude) throw badRequest('서버에 GEMINI_API_KEY가 아직 없어요. Google AI Studio에서 무료 키를 받아 Render 환경 변수에 넣어 주세요.');
  const fail = (/** @type {number} */ status, /** @type {string} */ msg) => {
    logger.warn({ status, err: msg }, 'quiz api error');
    if (status === 400 && /API key/i.test(msg)) return upstream('GEMINI_API_KEY가 맞지 않아요.');
    if (status === 401 || status === 403) return upstream('AI 키가 맞지 않아요.');
    if (status === 429) return upstream('무료 사용량을 다 썼어요. 잠시 뒤에 다시 해 주세요.');
    return upstream('시험지를 만들지 못했어요. 잠시 뒤에 다시 해 주세요.');
  };
  if (gem) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': gem, 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [...parts.map((p) => ({ inline_data: { mime_type: p.mime, data: p.data } })), { text: prompt }] }], generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 32000 } }),
      signal: AbortSignal.timeout(170_000),
    }).catch((e) => { logger.warn({ err: e.message }, 'quiz request failed'); return null; });
    if (!r) throw upstream('시험지를 만들지 못했어요. 잠시 뒤에 다시 해 주세요.');
    const data = /** @type {any} */ (await r.json().catch(() => null));
    if (!r.ok) throw fail(r.status, String(data?.error?.message ?? ''));
    return String((data?.candidates?.[0]?.content?.parts ?? []).map((/** @type {any} */ p) => p.text ?? '').join(''));
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': String(claude), 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: CLAUDE_MODEL, max_tokens: 16000, messages: [{ role: 'user', content: [...parts.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } })), { type: 'text', text: prompt }] }] }),
    signal: AbortSignal.timeout(170_000),
  }).catch((e) => { logger.warn({ err: e.message }, 'quiz request failed'); return null; });
  if (!r) throw upstream('시험지를 만들지 못했어요. 잠시 뒤에 다시 해 주세요.');
  const data = /** @type {any} */ (await r.json().catch(() => null));
  if (!r.ok) throw fail(r.status, String(data?.error?.message ?? ''));
  return String((data?.content ?? []).filter((/** @type {any} */ c) => c.type === 'text').map((/** @type {any} */ c) => c.text).join(''));
}

router.post('/quiz', async (req, res) => {
  const o = zMake.parse(req.body ?? {});
  if (o.mc + o.short + o.essay === 0) throw badRequest('문제 수를 정해 주세요.');
  const today = await one(`SELECT count(*)::int AS n FROM quizzes WHERE user_id=$1 AND created_at > now() - interval '1 day'`, [req.session.userId]);
  if ((today?.n ?? 0) >= 30) throw badRequest('오늘은 시험지를 30장까지 만들 수 있어요.');
  const text = await ask(o.images, PROMPT(o));
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  let quiz;
  try { quiz = zQuiz.parse(JSON.parse(json)); } catch (e) { logger.warn({ err: /** @type {Error} */ (e).message }, 'quiz parse failed'); throw upstream('시험지를 읽지 못했어요. 한 번 더 만들어 주세요.'); }
  // objective first, then short, then essay; numbered in that order
  const order = { mc: 0, short: 1, essay: 2 };
  quiz.questions.sort((a, b) => order[a.type] - order[b.type]);
  const id = uuid();
  await exec(`INSERT INTO quizzes(id,user_id,title,body) VALUES($1,$2,$3,$4)`, [id, req.session.userId, quiz.title, JSON.stringify(quiz)]);
  res.json({ id, ...quiz, created_at: new Date().toISOString() });
});

router.get('/quizzes', async (req, res) => {
  res.json(await many(`SELECT id, title, body->>'subject' AS subject, jsonb_array_length(body->'questions') AS n, created_at FROM quizzes WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`, [req.session.userId]));
});
router.get('/quizzes/:id', async (req, res) => {
  const q = await one(`SELECT id, body, created_at FROM quizzes WHERE id=$1 AND user_id=$2`, [req.params.id, req.session.userId]);
  if (!q) throw notFound();
  res.json({ id: q.id, ...q.body, created_at: q.created_at });
});
router.delete('/quizzes/:id', async (req, res) => {
  await exec(`DELETE FROM quizzes WHERE id=$1 AND user_id=$2`, [req.params.id, req.session.userId]);
  res.json({ ok: true });
});

export default router;
