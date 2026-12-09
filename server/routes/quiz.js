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
// tried in order: a model that is not there (or refuses the request) hands over to the next
const GEMINI_MODELS = [...new Set([process.env.GEMINI_MODEL, 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-flash-latest', 'gemini-3.1-flash-lite'].filter(Boolean))];

const zMake = z.object({
  images: z.array(z.string().regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/)).max(8).default([]),
  subject: z.string().trim().max(30).default(''),
  // left out: the model decides (by how much the notes hold)
  mc: z.number().int().min(0).max(30).optional(),
  short: z.number().int().min(0).max(20).optional(),
  essay: z.number().int().min(0).max(10).optional(),
  level: z.enum(['basic', 'normal', 'hard']).optional(),
});

const PROMPT = (/** @type {z.infer<typeof zMake>} */ o, /** @type {string[]} */ past = [], /** @type {Record<string, string[]>} */ others = {}) => `너는 한국 고등학교 전국연합학력평가·수능 출제 위원이야. 첨부한 사진은 학생의 개념 필기야 (공책이나 칠판·화이트보드를 찍은 사진일 수 있어. 칠판이면 분필 색깔별 강조와 화살표 관계까지 읽어 내고, 비스듬히 찍혀도 끝까지 읽어).
목표: 이 시험지를 풀고 해설까지 보면 필기의 개념을 빠짐없이 완벽하게 외우게 되는 것.
${o.images.length ? '' : '이번에는 새 필기 사진이 없어. 아래 누적 개념만으로 복습 시험지를 만들어.\n'}${Object.keys(others).length ? `지금까지 만든 과목과 그 누적 개념이야. 이번 필기가 이 중 한 과목이면 subject에 그 이름을 그대로 쓰고, 문제의 약 30%는 그 과목의 누적 개념에서 내:\n${Object.entries(others).map(([k, v]) => `[${k}] ${v.join(' / ')}`).join('\n')}\n` : ''}${past.length ? `이 과목에서 지금까지 배운 누적 개념 (예전 필기):\n${past.map((x) => `- ${x}`).join('\n')}\n${o.images.length ? '문제의 약 70%는 새 필기에서, 약 30%는 누적 개념에서 내서 예전 것도 계속 복습되게 해. 새 필기와 누적 개념을 엮은 문제도 좋아.' : '누적 개념이 고르게 나오게 해.'}\n` : ''}
1. 필기에서 개념·용어·정의·공식·조건·예외·비교 포인트를 하나도 빠뜨리지 말고 모두 읽어 내. 글씨가 흐려 확실하지 않은 내용은 쓰지 마.
2. 읽어 낸 개념이 전부 최소 한 문제 이상에 나오게 해. 핵심 개념은 다른 각도(정의 / 적용 / 비교 / 반례)로 두 번 이상 나오게 해.
3. 모의고사 형식으로 내: "다음 중 옳은 것은?", "옳지 않은 것은?", <보기>의 ㄱ·ㄴ·ㄷ 중 옳은 것만을 고른 합답형, 자료·상황 제시형. 단순 암기 확인보다 개념을 새 상황에 적용해야 풀리게.
4. ${o.mc == null ? '문제 수와 난이도는 필기 분량과 개념 수에 맞게 네가 정해: 모든 개념을 다 다룰 만큼, 보통 15~25문항, 객관식 5지선다 위주에 단답·빈칸 몇 개, 서술형 1~3개, 난이도는 중~상 (고난도 3점 몇 개 포함).' : `문제 수: 객관식 5지선다 ${o.mc}개, 단답·빈칸 ${o.short ?? 0}개, 서술형 ${o.essay ?? 0}개. 난이도: ${o.level === 'basic' ? '기본' : o.level === 'hard' ? '상 (고난도 3점 포함)' : '중'}.`}${o.subject ? ` 과목: ${o.subject}.` : ' 과목은 필기를 보고 정해 (예: 생명과학 I, 통합사회, 수학 I).'} 각 문항에 배점(2 또는 3, 서술형은 4~6)을 붙여.
5. 객관식은 정답이 정확히 하나, 오답 선지는 학생이 헷갈리는 오개념으로. 정답 번호가 고르게 퍼지게.
6. 해설은 왜 맞는지, 오답 선지가 왜 틀렸는지, 그리고 외워야 할 핵심 한 줄을 적어. 서술형은 채점 요소를 적어.
7. 마지막에 summary로 필기 개념을 시험 직전 암기용 한 줄 정리로 빠짐없이 적어.
8. 그림·그래프·표·구조도·실험 장치가 있어야 실제 모의고사 같은 문제는 "svg" 필드에 그 자료를 직접 그려. 전체 문항의 30% 이상은 자료(그림·그래프·표)가 있는 문제로 해. SVG 규칙: <svg viewBox="0 0 400 260" xmlns="http://www.w3.org/2000/svg">로 시작, 검정 선과 글자만(fill none 또는 #000, 회색 #888 가능), 글자는 font-size 13 이상, 이미지·스크립트·링크 없이. 문제 본문은 그 그림을 "그림은 …이다", "표는 …이다"처럼 가리켜.
9. 수식은 일반 텍스트로 (x^2, √, ≤ 같은 기호). <보기>는 문제 본문 안에 줄바꿈으로 "<보기>\nㄱ. …\nㄴ. …\nㄷ. …"처럼 넣어.
JSON 하나만 출력해. 설명 문장, 코드 블록 표시 없이:
{"title":"시험지 제목","subject":"과목","concepts":["이번 필기에서 읽은 개념 (새 필기가 없으면 시험에 쓴 개념)", ...],"summary":["암기용 한 줄 정리", ...],
 "questions":[{"type":"mc","q":"문제","svg":"<svg …>…</svg> (자료가 있을 때만)","choices":["…","…","…","…","…"],"answer":3,"points":2,"explain":"해설","concept":"관련 개념"},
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
    svg: z.string().max(30000).optional(),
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
    return upstream(`시험지를 만들지 못했어요. (${status || '연결'} ${msg.slice(0, 120)})`);
  };
  if (gem) {
    /** @type {any} */
    let last = null;
    for (const model of GEMINI_MODELS) {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(String(model))}:generateContent`, {
        method: 'POST',
        headers: { 'x-goog-api-key': gem, 'content-type': 'application/json' },
        body: JSON.stringify({ contents: [{ role: 'user', parts: [...parts.map((p) => ({ inline_data: { mime_type: p.mime, data: p.data } })), { text: prompt }] }], generationConfig: { responseMimeType: 'application/json' } }),
        signal: AbortSignal.timeout(280_000),
      }).catch((e) => { logger.warn({ model, err: e.message }, 'quiz request failed'); return null; });
      if (!r) { last = { status: 0, msg: '연결 실패' }; continue; }
      const data = /** @type {any} */ (await r.json().catch(() => null));
      if (r.ok) {
        const text = String((data?.candidates?.[0]?.content?.parts ?? []).map((/** @type {any} */ p) => p.text ?? '').join(''));
        if (text) return text;
        last = { status: 200, msg: `빈 응답 (${data?.candidates?.[0]?.finishReason ?? data?.promptFeedback?.blockReason ?? '이유 없음'})` };
        continue;
      }
      const err = { status: r.status, msg: String(data?.error?.message ?? '') };
      if (!last || last.status === 404 || last.status === 0) last = err;
      logger.warn({ model, status: r.status, err: err.msg }, 'quiz api error');
      // a wrong key or the free limit: the next model would say the same
      if (r.status === 401 || r.status === 403 || r.status === 429 || (r.status === 400 && /API key/i.test(err.msg))) break;
    }
    throw fail(last?.status ?? 0, last?.msg ?? '');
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

/** A figure the model drew, kept only as plain drawing: no scripts, handlers, links, embedded pages or images. */
export function cleanSvg(/** @type {string | undefined} */ svg) {
  if (!svg || !/^\s*<svg[\s>]/i.test(svg) || !/<\/svg>\s*$/i.test(svg)) return undefined;
  if (/<(script|foreignObject|iframe|image|use|a|animate|set)\b/i.test(svg)) return undefined;
  if (/\son\w+\s*=|javascript:|href\s*=|url\(\s*['"]?\s*(https?:|data:)/i.test(svg)) return undefined;
  return svg.trim();
}

/** What a subject has covered so far (from its earlier tests), one line each, newest first, no repeats. */
async function pastOf(/** @type {string} */ userId, /** @type {string} */ subject) {
  if (!subject) return [];
  const rows = await many(`SELECT body FROM quizzes WHERE user_id=$1 AND subject=$2 ORDER BY created_at DESC LIMIT 60`, [userId, subject]);
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const r of rows) for (const x of [...(r.body?.summary ?? []), ...(r.body?.concepts ?? [])]) { const k = String(x).trim(); if (k && !seen.has(k)) { seen.add(k); out.push(k); } }
  return out.slice(0, 160);
}

/** @param {{ body: any, session: { userId: string } }} req */
async function makeQuiz(req) {
  const o = zMake.parse(req.body ?? {});
  if (o.mc != null && o.mc + (o.short ?? 0) + (o.essay ?? 0) === 0) throw badRequest('문제 수를 정해 주세요.');
  const past = await pastOf(req.session.userId, o.subject);
  // no subject given: every subject so far with a few of its points, so the model can file the notes and add up
  /** @type {Record<string, string[]>} */
  const others = {};
  if (!o.subject) {
    const subs = await many(`SELECT subject FROM quizzes WHERE user_id=$1 AND subject <> '' GROUP BY subject ORDER BY max(created_at) DESC LIMIT 8`, [req.session.userId]);
    for (const r of subs) others[r.subject] = (await pastOf(req.session.userId, r.subject)).slice(0, 40);
  }
  if (!o.images.length && !past.length) throw badRequest(o.subject ? `${o.subject}은(는) 아직 쌓인 필기가 없어요. 필기 사진을 올려 주세요.` : '필기 사진을 올려 주세요.');
  const today = await one(`SELECT count(*)::int AS n FROM quizzes WHERE user_id=$1 AND created_at > now() - interval '1 day'`, [req.session.userId]);
  if ((today?.n ?? 0) >= 30) throw badRequest('오늘은 시험지를 30장까지 만들 수 있어요.');
  const text = await ask(o.images, PROMPT(o, past, others));
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  let quiz;
  try { quiz = zQuiz.parse(JSON.parse(json)); } catch (e) { logger.warn({ err: /** @type {Error} */ (e).message }, 'quiz parse failed'); throw upstream('시험지를 읽지 못했어요. 한 번 더 만들어 주세요.'); }
  // objective first, then short, then essay; numbered in that order
  const order = { mc: 0, short: 1, essay: 2 };
  quiz.questions.sort((a, b) => order[a.type] - order[b.type]);
  for (const q of quiz.questions) q.svg = cleanSvg(q.svg);
  if (o.subject) quiz.subject = o.subject;
  const id = uuid();
  await exec(`INSERT INTO quizzes(id,user_id,title,body,subject) VALUES($1,$2,$3,$4,$5)`, [id, req.session.userId, quiz.title, JSON.stringify(quiz), quiz.subject || '']);
  // about 2 minutes a question, 6 for 서술형, in steps of 10
  const mins = Math.max(20, Math.min(120, Math.ceil(quiz.questions.reduce((a, q) => a + (q.type === 'essay' ? 6 : q.type === 'short' ? 1.5 : 2), 0) / 10) * 10));
  const filed = await fileQuiz(req.session.userId, id, `시험지 · ${quiz.title}`, quiz.subject || '', mins).catch((e) => { logger.warn({ err: e.message }, 'quiz filing failed'); return null; });
  return { id, ...quiz, ...(filed ?? {}), created_at: new Date().toISOString() };
}

/**
 * 백지 테스트: the notes' own outline (headings, boxes, tables, figures, numbered points) with every piece of content
 * taken out, to write back from memory; the content itself kept as the key.
 */
const BLANK_PROMPT = `첨부한 사진은 학생의 개념 필기야 (공책이나 칠판을 찍은 사진일 수 있어, 비스듬하거나 어두워도 끝까지 읽어). 백지 테스트지를 만들어: 필기의 구조와 테두리(제목, 소제목, 번호, 상자, 표, 그림, 화살표 흐름)는 그대로 두고 내용은 모두 비워서, 학생이 기억만으로 채우게.
규칙:
1. 필기의 순서와 계층을 그대로 따라. 소제목과 번호·기호(1. ① - ▶)는 남기고, 그 아래 내용은 빈칸으로.
2. 빈칸 하나하나에 "lines"(쓸 줄 수)를 실제 내용 분량에 맞게 정해. 내용이 몇 개 항목인지(예: 특징 3가지)는 "hint"로 짧게 알려 줘도 돼. 정답이 되는 낱말은 hint에 절대 쓰지 마.
3. 표는 머리글(행·열 제목)만 남기고 칸은 비워. 그림·도식은 선과 화살표만 남기고 글자(이름표)는 지운 SVG로 그려 (viewBox 0 0 400 260, 검정 선, 이름표 자리는 작은 빈 네모).
4. 각 빈칸의 원래 내용은 "answer"에 적어서 채점용으로 써. 흐린 글씨는 추측하지 마.
JSON 하나만 출력해. 설명 문장, 코드 블록 표시 없이:
{"title":"제목","subject":"과목","blocks":[
 {"kind":"heading","level":1,"text":"단원·소제목"},
 {"kind":"blank","label":"번호나 항목 이름 (예: 1. 정의)","hint":"3가지","lines":2,"answer":"원래 내용"},
 {"kind":"table","headers":["","열1","열2"],"rows":[["행1","",""]],"answer":[["행1","내용","내용"]]},
 {"kind":"figure","svg":"<svg …>…</svg>","label":"그림 제목","answer":"이름표 내용"}]}`;

const zBlank = z.object({
  title: z.string().max(120), subject: z.string().max(40).optional().default(''),
  blocks: z.array(z.object({
    kind: z.enum(['heading', 'blank', 'table', 'figure']),
    level: z.number().int().min(1).max(3).optional(), text: z.string().max(300).optional(),
    label: z.string().max(300).optional(), hint: z.string().max(100).optional(), lines: z.number().int().min(1).max(20).optional(),
    headers: z.array(z.string().max(100)).max(10).optional(), rows: z.array(z.array(z.string().max(200)).max(10)).max(30).optional(),
    svg: z.string().max(30000).optional(), answer: z.any().optional(),
  })).min(1).max(200),
});

/** The AI's clean redrawing of a board's frame: only drawing elements, no text, nothing that runs or links. */
function frameSvg(/** @type {string | undefined} */ svg) {
  const ok = cleanSvg(svg);
  if (!ok || /<text\b/i.test(ok) || !/<(line|polyline|path|rect|circle|ellipse)\b/i.test(ok)) return null;
  return ok;
}

/** 백지 테스트: where every piece of writing sits in each photo, so it alone can be wiped from the photo. */
const ERASE_PROMPT = (/** @type {number} */ n) => `첨부한 사진 ${n}장은 학생의 개념 필기야 (공책·칠판·화이트보드). 백지 테스트를 만들 거야: 사진은 그대로 두고 글자만 지워서, 학생이 그 자리에 기억으로 다시 써 넣게.
각 사진에서 글자(손글씨·인쇄 글자·숫자·기호·수식, 한 단어나 한 줄 단위)가 있는 자리를 모두 찾아서 상자로 알려 줘.
- 선, 테두리, 표의 칸 선, 화살표, 밑줄, 도형, 그림은 상자에 넣지 마 (그대로 남아야 해). 그림 안의 이름표 글자는 넣어.
- 상자는 글자에 딱 맞게, 글자 하나도 삐져나오지 않게. 줄마다 따로.
- 좌표는 [ymin, xmin, ymax, xmax], 사진 크기를 0~1000으로 본 정수.
- 칠판·화이트보드·공책 페이지 자체의 네 모서리를 "board"로 알려 줘: [[x,y] 왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래], 0~1000. 칠판 틀(테두리)은 빼고 필기가 있는 판 안쪽만.
- 그리고 "frame"에 그 판을 반듯하게 편 모습으로, 글자를 뺀 틀만 깨끗한 SVG로 다시 그려 줘 (보정한 백지 양식):
  · <svg viewBox="0 0 1000 H" xmlns="http://www.w3.org/2000/svg">, H = round(1000 × 판의 실제 세로/가로 비율).
  · 분필 색과 상관없이 글자가 아닌 것은 전부: 표·칸을 나누는 선, 세로·가로 구분선, 괄호·중괄호({), 화살표(머리 포함), 글자를 두른 동그라미·네모, 도식·그림(지도, 그래프, 구조도)의 선.
  · 원래 위치와 크기 그대로. 손으로 그은 삐뚤삐뚤한 선은 곧게 정리해.
  · 글자(text 요소)는 절대 넣지 마. line, polyline, path, rect, circle, ellipse만, stroke="#000" stroke-width="3" fill="none".
JSON 하나만 출력해. 설명, 코드 블록 표시 없이:
{"title":"필기 제목","subject":"과목","concepts":["필기의 핵심 개념", ...],"pages":[{"image":1,"board":[[x,y],[x,y],[x,y],[x,y]],"frame":"<svg …>…</svg>","boxes":[[ymin,xmin,ymax,xmax], ...]}, ...]}`;
const zErase = z.object({
  title: z.string().max(120), subject: z.string().max(40).optional().default(''),
  concepts: z.array(z.string().max(200)).max(80).default([]),
  pages: z.array(z.object({ image: z.number().int().min(1).max(8), board: z.array(z.array(z.number().min(0).max(1000)).length(2)).length(4).optional(), frame: z.string().max(200000).optional(), boxes: z.array(z.array(z.number().min(0).max(1000)).length(4)).max(2000) })).max(8),
});

/** @param {{ body: any, session: { userId: string } }} req */
async function makeBlank(req) {
  const o = z.object({ images: z.array(z.string().regex(/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/)).min(1).max(8) }).parse(req.body ?? {});
  const today = await one(`SELECT count(*)::int AS n FROM quizzes WHERE user_id=$1 AND created_at > now() - interval '1 day'`, [req.session.userId]);
  if ((today?.n ?? 0) >= 30) throw badRequest('오늘은 30장까지 만들 수 있어요.');
  const text = await ask(o.images, ERASE_PROMPT(o.images.length));
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  let found;
  try { found = zErase.parse(JSON.parse(json)); } catch (e) { logger.warn({ err: /** @type {Error} */ (e).message }, 'blank parse failed'); throw upstream('백지 테스트지를 읽지 못했어요. 한 번 더 해 주세요.'); }
  // the photo itself, as it was, with where its writing is: the page wipes those spots and keeps everything else
  const pages = o.images.map((image, i) => { const f = found.pages.find((p) => p.image === i + 1); return { image, board: f?.board ?? null, frame: frameSvg(f?.frame), boxes: (f?.boxes ?? []).filter((x) => x[2] > x[0] && x[3] > x[1]) }; });
  const body = { type: 'blank', title: found.title, subject: found.subject, pages, questions: [], concepts: found.concepts };
  const id = uuid();
  await exec(`INSERT INTO quizzes(id,user_id,title,body,subject) VALUES($1,$2,$3,$4,$5)`, [id, req.session.userId, `백지 · ${found.title}`, JSON.stringify(body), found.subject || '']);
  const words = pages.reduce((a, p) => a + p.boxes.length, 0);
  const mins = Math.max(20, Math.min(90, Math.ceil(words / 4 / 10) * 10));
  const filed = await fileQuiz(req.session.userId, id, `백지 · ${found.title}`, found.subject || '', mins).catch((e) => { logger.warn({ err: e.message }, 'blank filing failed'); return null; });
  return { id, ...body, ...(filed ?? {}), title: `백지 · ${found.title}`, created_at: new Date().toISOString() };
}

/**
 * A made test becomes something to do: a 자료함 print with its own barcode (printed on the paper, scanned to start
 * it like any other print) and a 할 일 with that print, placed in the first free time from now (within two weeks).
 */
async function fileQuiz(/** @type {string} */ userId, /** @type {string} */ quizId, /** @type {string} */ title, /** @type {string} */ subject, /** @type {number} */ minutes) {
  const { randomMaterialCode } = await import('./materials.js');
  const { todayKST, addDays } = await import('../lib/dates.js');
  let code = '';
  for (let i = 0; i < 30 && !code; i += 1) {
    const c = randomMaterialCode();
    const used = await one(`SELECT 1 FROM materials WHERE user_id=$1 AND (code=$2 OR $2=ANY(alt_codes)) UNION ALL SELECT 1 FROM material_folders WHERE user_id=$1 AND code=$2 LIMIT 1`, [userId, c]);
    if (!used) code = c;
  }
  if (!code) return null;
  const materialId = uuid();
  await exec(`INSERT INTO materials(id,user_id,kind,code,title,subject,status,note,time_limit_minutes) VALUES($1,$2,'print',$3,$4,$5,'new',$6,$7)`, [materialId, userId, code, title.slice(0, 200), subject.slice(0, 40), `quiz:${quizId}`, minutes]);
  const taskId = uuid();
  const today = todayKST();
  await exec(`INSERT INTO tasks(id,user_id,title,due_date,duration_minutes,category,material_id,material_ids,created_at,updated_at) VALUES($1,$2,$3,$4,$5,'공부',$6,$7,now(),now())`, [taskId, userId, title.slice(0, 200), today, minutes, materialId, [materialId]]);
  const { autoPlaceTasks } = await import('./tasks.js');
  // the first free time from now on (not only today), up to two weeks ahead
  await autoPlaceTasks(userId, { from: today, to: addDays(today, 13), ids: [taskId], fromToday: true }).catch((e) => logger.warn({ userId, err: e.message }, 'quiz task placing failed'));
  await exec(`UPDATE quizzes SET body = body || jsonb_build_object('code', $2::text, 'material_id', $3::text, 'task_id', $4::text) WHERE id=$1`, [quizId, code, materialId, taskId]);
  return { code, material_id: materialId, task_id: taskId };
}

/**
 * Making takes a minute or two (longer than the web proxy waits), so it runs as a job: the request answers at once
 * with a job id, and the page asks how it is going until the test is there or the reason it could not be made.
 */
/** @type {Map<string, { userId: string, at: number, status: 'running' | 'done' | 'error', result?: any, error?: string }>} */
const jobs = new Map();
function startJob(/** @type {import('express').Request} */ req, /** @type {(r: any) => Promise<any>} */ make) {
  const id = uuid();
  const userId = req.session.userId;
  for (const [k, j] of jobs) if (Date.now() - j.at > 60 * 60_000) jobs.delete(k);
  jobs.set(id, { userId, at: Date.now(), status: 'running' });
  void make({ body: req.body, session: { userId } })
    .then((result) => jobs.set(id, { userId, at: Date.now(), status: 'done', result }))
    .catch((e) => { if (!e?.status) logger.warn({ err: e?.message }, 'quiz job failed'); jobs.set(id, { userId, at: Date.now(), status: 'error', error: e?.status ? String(e.message) : '시험지를 만들지 못했어요. 잠시 뒤에 다시 해 주세요.' }); });
  return id;
}
router.post('/quiz', async (req, res) => {
  zMake.parse(req.body ?? {});
  if (!process.env.GEMINI_API_KEY && !process.env.ANTHROPIC_API_KEY) throw badRequest('서버에 GEMINI_API_KEY가 아직 없어요. Google AI Studio에서 무료 키를 받아 Render 환경 변수에 넣어 주세요.');
  res.status(202).json({ job: startJob(req, makeQuiz) });
});
router.post('/quiz/blank', async (req, res) => {
  if (!process.env.GEMINI_API_KEY && !process.env.ANTHROPIC_API_KEY) throw badRequest('서버에 GEMINI_API_KEY가 아직 없어요. Google AI Studio에서 무료 키를 받아 Render 환경 변수에 넣어 주세요.');
  res.status(202).json({ job: startJob(req, makeBlank) });
});
router.get('/quiz/jobs/:id', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const j = jobs.get(req.params.id);
  if (!j || j.userId !== req.session.userId) throw notFound('만들던 시험지를 찾지 못했어요. 다시 만들어 주세요.');
  res.json({ status: j.status, result: j.result ?? null, error: j.error ?? null });
});

router.get('/quizzes', async (req, res) => {
  res.json(await many(`SELECT id, title, subject, CASE WHEN body->>'type' = 'blank' THEN 0 ELSE jsonb_array_length(body->'questions') END AS n, body->>'type' AS type, created_at FROM quizzes WHERE user_id=$1 ORDER BY created_at DESC LIMIT 200`, [req.session.userId]));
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
