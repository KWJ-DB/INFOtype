// @ts-check
import { exec, many, one, tx } from '../db/pool.js';
import { uuid } from './crypto.js';
import { badRequest, notFound } from './errors.js';

const CIRCLED = '①②③④⑤⑥⑦⑧⑨';

/** Answer keys that come with a book, matched by its title. */
const PRESETS = [
  {
    match: /매\s*3\s*비/,
    text: `## 1주차 독서 이론/인문
첫날: 531233251
2일째: 453252435551144533
3일째: 134123142454131234
4일째: 1343233144542455
5일째: 5445344221243325
6일째: 315531123422542
## 2주차 사회
8일째: 25433254524321
9일째: 134553154243132
10일째: 23251332254255
11일째: 3541515432424
12일째: 35131351423542
13일째: 32135552314525
## 3주차 과학/기술
15일째: 5254231545
16일째: 52412422143
17일째: 213343411243
18일째: 5131541354
19일째: 531112225533
20일째: 3533242542155
## 4주차 과학·기술/융합
22일째: 42414224233
23일째: 545231423152
24일째: 345214342553245252
25일째: 431524251244411233
26일째: 542143414324154424
27일째: 345141154132523121
## 5주차 비문학 실전
29일째: 41332151454112522
30일째: 13515144314523452
31일째: 12233153452312345
32일째: 35212344514535443
33일째: 33555443253225151
34일째: 14253553115123354`,
  },
];

/**
 * "배점: 2" (all 2), "배점: 2, 3점 5 12 20" (2, but 5·12·20번 3), or one number per question ("2 2 3 …" / "22323…").
 * @param {string} body @param {number} n questions
 */
export function parsePoints(body, n, lenient = false) {
  const b = body.trim();
  const groups = [...b.matchAll(/(\d{1,2}(?:\.\d)?)\s*점\s*[:：]?\s*([\d\s,]+)/g)];
  const rest = b.replace(/(\d{1,2}(?:\.\d)?)\s*점\s*[:：]?\s*([\d\s,]+)/g, ' ').replace(/[,\s]+/g, ' ').trim();
  const nums = rest ? (!groups.length && /^\d+$/.test(rest) && rest.length === n && n > 1 ? [...rest].map(Number) : rest.split(' ').map(Number)) : [];
  if (nums.some((x) => !Number.isFinite(x) || x < 0 || x > 100)) throw badRequest('배점은 숫자로 써 주세요.');
  /** @type {number[]} */
  let pts;
  if (!groups.length && nums.length === n) pts = nums;
  else if (nums.length <= 1) pts = Array(n).fill(nums[0] ?? 1);
  else if (lenient) pts = Array(n).fill(nums[0]);
  else throw badRequest(`배점이 ${n}문항과 맞지 않아요.`);
  for (const g of groups) {
    const v = Number(g[1]);
    for (const q of g[2].split(/[\s,]+/).filter(Boolean).map(Number)) {
      if (lenient && (q < 1 || q > n)) continue;
      if (!Number.isInteger(q) || q < 1 || q > n) throw badRequest(`배점의 ${q}번은 없는 문항이에요.`);
      pts[q - 1] = v;
    }
  }
  return pts;
}

/**
 * "## chapter" lines start a chapter; "label: answers" lines are one 회차. Answers are digits written
 * together (53123), or numbers split by spaces or commas (12 3 7), or circled numbers (⑤③①).
 * A "배점: …" line under a 회차 gives its points; one before every 회차 is shared.
 * @param {string} text
 */
export function parseKeyText(text) {
  /** @type {{ chapter: string, label: string, answers: number[], points: number[] }[]} */
  const out = [];
  let chapter = '';
  /** @type {string | null} 배점 written before any 회차: used by every 회차 without its own */
  let shared = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) { chapter = line.replace(/^#+\s*/, '').slice(0, 80); continue; }
    const pm = /^배점\s*[:：]?\s*(.*)$/.exec(line);
    if (pm) {
      const last = out[out.length - 1];
      if (last && !last.points.length) last.points = parsePoints(pm[1], last.answers.length);
      else shared = pm[1];
      continue;
    }
    const m = /^(.{1,40}?)\s*[:：]\s*(.+)$/.exec(line);
    if (!m) throw badRequest(`"${line.slice(0, 30)}" 줄은 "회차: 정답" 모양이어야 해요.`);
    const body = m[2].replace(/[①-⑨]/g, (c) => ` ${CIRCLED.indexOf(c) + 1} `).replace(/\b\d{1,2}\s*[.)]\s*/g, (s) => (/^\d{1,2}\s*[.)]/.test(s) ? ' ' : s)).trim();
    const answers = /[\s,]/.test(body) ? body.split(/[\s,]+/).filter(Boolean).map(Number) : [...body].map(Number);
    if (!answers.length || answers.some((n) => !Number.isInteger(n) || n < 0 || n > 999)) throw badRequest(`"${m[1]}" 정답에 숫자가 아닌 게 있어요.`);
    if (answers.length > 100) throw badRequest(`"${m[1]}"는 100문항까지만 넣을 수 있어요.`);
    out.push({ chapter, label: m[1].trim(), answers, points: [] });
  }
  if (shared !== null) for (const r of out) if (!r.points.length) r.points = parsePoints(/** @type {string} */ (shared), r.answers.length, true);
  // Every question worth the same is no 배점 at all.
  for (const r of out) if (r.points.length && r.points.every((p) => p === 1)) r.points = [];
  if (out.length > 300) throw badRequest('회차는 300개까지만 넣을 수 있어요.');
  return out;
}

/** "배점: 2, 3점 5 12 20" @param {number[]} p */
export function pointsText(p) {
  /** @type {Map<number, number>} */
  const count = new Map();
  for (const v of p) count.set(v, (count.get(v) ?? 0) + 1);
  const base = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const others = [...count.keys()].filter((v) => v !== base).sort((a, b) => a - b);
  return `배점: ${base}${others.map((v) => `, ${v}점 ${p.map((x, i) => (x === v ? i + 1 : 0)).filter(Boolean).join(' ')}`).join('')}`;
}

/** The key written back as text, for editing. @param {{ chapter: string, label: string, answers: number[], points?: number[] }[]} rows */
export function keyText(rows) {
  let chapter = null;
  const lines = [];
  for (const r of rows) {
    if (r.chapter !== chapter) { chapter = r.chapter; if (chapter) lines.push(`## ${chapter}`); }
    const a = /** @type {number[]} */ (r.answers);
    lines.push(`${r.label}: ${a.every((n) => n >= 0 && n <= 9) ? a.join('') : a.join(' ')}`);
    const p = /** @type {number[]} */ (r.points ?? []);
    if (p.length) lines.push(pointsText(p));
  }
  return lines.join('\n');
}

async function ownMaterial(/** @type {string} */ userId, /** @type {string} */ id) {
  const m = await one('SELECT id, title, code, subject FROM materials WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!m) throw notFound('자료를 찾을 수 없어요.');
  return m;
}

async function writeKeys(/** @type {string} */ userId, /** @type {string} */ materialId, /** @type {ReturnType<typeof parseKeyText>} */ rows) {
  await tx(async (c) => {
    const old = (await c.query('SELECT id, ord, label FROM material_answer_keys WHERE material_id=$1', [materialId])).rows;
    // A 회차 kept under the same name keeps its marks; the rest go.
    const byLabel = new Map(old.map((o) => [o.label, o.id]));
    await c.query('UPDATE material_answer_keys SET ord = -1 - ord WHERE material_id=$1', [materialId]);
    const kept = new Set();
    for (const [i, r] of rows.entries()) {
      const id = byLabel.get(r.label);
      if (id && !kept.has(id)) {
        kept.add(id);
        await c.query('UPDATE material_answer_keys SET ord=$2, chapter=$3, answers=$4::jsonb, points=$5::jsonb WHERE id=$1', [id, i, r.chapter, JSON.stringify(r.answers), JSON.stringify(r.points ?? [])]);
      } else {
        await c.query('INSERT INTO material_answer_keys(id,user_id,material_id,ord,chapter,label,answers,points) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)', [uuid(), userId, materialId, i, r.chapter, r.label, JSON.stringify(r.answers), JSON.stringify(r.points ?? [])]);
      }
    }
    await c.query('DELETE FROM material_answer_keys WHERE material_id=$1 AND ord < 0', [materialId]);
  });
}

/** Points earned and the most there are, when the 회차 has 배점. @param {number[]} right @param {number[]} points @param {number[]} mine */
function scoreOf(right, points, mine) {
  if (!Array.isArray(points) || points.length !== right.length) return { score: null, max: null };
  const r1 = (/** @type {number} */ x) => Math.round(x * 10) / 10;
  return { score: r1(points.reduce((n, p, i) => n + (mine[i] && mine[i] === right[i] ? p : 0), 0)), max: r1(points.reduce((n, p) => n + p, 0)) };
}

/**
 * Whose record: a name marked on the sheet. The account owner's own name (or none) is NULL.
 * @param {string} userId @param {unknown} raw
 */
async function whoOf(userId, raw) {
  const name = typeof raw === 'string' ? raw.trim().slice(0, 20) : '';
  if (!name) return null;
  const u = await one('SELECT display_name FROM users WHERE id=$1', [userId]);
  return u?.display_name && u.display_name.trim() === name ? null : name;
}

/**
 * The same book in another account (by ISBN, else title; made if missing), with every 회차 of this book's answer key
 * it lacks copied in. Returns that account's material id.
 * @param {string} targetId @param {string} fromUser @param {string} fromMaterial
 */
export async function copyBook(targetId, fromUser, fromMaterial) {
  const src = await one('SELECT title, subject, isbn FROM materials WHERE id=$1 AND user_id=$2', [fromMaterial, fromUser]);
  if (!src) throw notFound('자료를 찾을 수 없어요.');
  let mat = src.isbn ? await one(`SELECT id FROM materials WHERE user_id=$1 AND isbn=$2 ORDER BY created_at LIMIT 1`, [targetId, src.isbn]) : null;
  mat ??= await one(`SELECT id FROM materials WHERE user_id=$1 AND title=$2 ORDER BY (kind='book') DESC, created_at LIMIT 1`, [targetId, src.title]);
  if (!mat) {
    const { randomMaterialCode } = await import('../routes/materials.js');
    for (let i = 0; i < 8 && !mat; i++) {
      mat = await one(`INSERT INTO materials(id,user_id,kind,code,title,subject,isbn) VALUES($1,$2,'book',$3,$4,$5,$6) ON CONFLICT (user_id, code) DO NOTHING RETURNING id`,
        [uuid(), targetId, randomMaterialCode(), src.title, src.subject || '', src.isbn || '']);
    }
    if (!mat) throw badRequest('책을 만들지 못했어요.');
  }
  const rows = await many('SELECT chapter, label, answers, points FROM material_answer_keys WHERE material_id=$1 AND user_id=$2 ORDER BY ord', [fromMaterial, fromUser]);
  const have = new Set((await many('SELECT label FROM material_answer_keys WHERE material_id=$1', [mat.id])).map((r) => r.label));
  let ord = Number((await one('SELECT coalesce(max(ord), -1)::int AS m FROM material_answer_keys WHERE material_id=$1', [mat.id]))?.m ?? -1);
  for (const r of rows) {
    if (have.has(r.label)) continue;
    await exec('INSERT INTO material_answer_keys(id,user_id,material_id,ord,chapter,label,answers,points) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb)',
      [uuid(), targetId, mat.id, ++ord, r.chapter, r.label, JSON.stringify(r.answers), JSON.stringify(r.points ?? [])]);
  }
  return /** @type {string} */ (mat.id);
}

/**
 * The book a printed answer sheet belongs to, by the code in its QR. A sheet printed from someone else's book
 * brings that book (with its answers) into my account.
 * @param {string} userId @param {unknown} codeRaw
 */
export async function bookForSheet(userId, codeRaw) {
  const code = String(codeRaw || '').trim().toUpperCase().slice(0, 40);
  if (!code) throw badRequest('답안지 QR을 읽지 못했어요.');
  const own = await one('SELECT id, title FROM materials WHERE user_id=$1 AND (code=$2 OR $2 = ANY(alt_codes)) LIMIT 1', [userId, code]);
  if (own) return own;
  const other = await one('SELECT id, user_id FROM materials WHERE code=$1 AND user_id<>$2 LIMIT 1', [code, userId]);
  if (!other) throw notFound('이 답안지의 자료를 찾지 못했어요.');
  const id = await copyBook(userId, other.user_id, other.id);
  return one('SELECT id, title FROM materials WHERE id=$1', [id]);
}

/**
 * Put a graded 회차 into another account: the same book there (by ISBN, else title; made if missing),
 * with this book's answer key copied in when it lacks that 회차.
 * @param {string} targetId @param {string} fromUser @param {string} fromMaterial
 * @param {{ label: string, answers: number[], points: number[] }} key @param {number[]} mine @param {number} sec
 */
async function deliverMark(targetId, fromUser, fromMaterial, key, mine, sec) {
  const matId = await copyBook(targetId, fromUser, fromMaterial);
  const tkey = await one('SELECT id, answers, points FROM material_answer_keys WHERE material_id=$1 AND user_id=$2 AND label=$3', [matId, targetId, key.label]);
  if (!tkey) throw badRequest('상대 계정에 정답을 넣지 못했어요.');
  const mat = { id: matId };
  const right = /** @type {number[]} */ (tkey.answers);
  const theirs = right.map((_, i) => mine[i] ?? 0);
  const correct = theirs.reduce((n, a, i) => n + (a && a === right[i] ? 1 : 0), 0);
  const row = await one(
    'INSERT INTO material_answer_marks(id,user_id,material_id,key_id,answers,correct,total,seconds) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8) RETURNING id, key_id, answers, correct, total, seconds, created_at',
    [uuid(), targetId, mat.id, tkey.id, JSON.stringify(theirs), correct, right.length, sec],
  );
  return { ...row, key: right, ...scoreOf(right, tkey.points, theirs) };
}

export const answerActions = {
  /** Every 회차 with its last sheet, and how each chapter is going. */
  async keys(/** @type {string} */ userId, /** @type {string} */ materialId, /** @type {unknown} */ whoRaw = null) {
    const m = await ownMaterial(userId, materialId);
    const who = await whoOf(userId, whoRaw);
    let rows = await many('SELECT id, ord, chapter, label, answers, points FROM material_answer_keys WHERE material_id=$1 ORDER BY ord', [materialId]);
    const preset = PRESETS.find((p) => p.match.test(m.title));
    if (!rows.length && preset) {
      await writeKeys(userId, materialId, parseKeyText(preset.text));
      rows = await many('SELECT id, ord, chapter, label, answers, points FROM material_answer_keys WHERE material_id=$1 ORDER BY ord', [materialId]);
    }
    const marks = await many('SELECT id, key_id, answers, correct, total, seconds, created_at, who FROM material_answer_marks WHERE material_id=$1 AND user_id=$2 AND who IS NOT DISTINCT FROM $3 ORDER BY created_at', [materialId, userId, who]);
    const people = (await many('SELECT DISTINCT who FROM material_answer_marks WHERE material_id=$1 AND user_id=$2 AND who IS NOT NULL ORDER BY who', [materialId, userId])).map((r) => r.who);
    /** @type {Map<string, any[]>} */
    const byKey = new Map();
    // Scores are worked out again against the key as it is now, so fixing a wrong answer in the key fixes old sheets too.
    const keyOf = new Map(rows.map((r) => [r.id, r]));
    for (const k of marks) {
      const kr = keyOf.get(k.key_id);
      if (kr) {
        const right = /** @type {number[]} */ (kr.answers);
        k.correct = right.reduce((n, a, i) => n + (k.answers[i] && k.answers[i] === a ? 1 : 0), 0);
        k.total = right.length;
        Object.assign(k, scoreOf(right, kr.points, k.answers));
      }
      byKey.set(k.key_id, [...(byKey.get(k.key_id) ?? []), k]);
    }
    /** @type {any[]} */
    const items = rows.map((r) => {
      const list = byKey.get(r.id) ?? [];
      return { ...r, first: list[0] ?? null, last: list[list.length - 1] ?? null, tries: list.length };
    });
    /** @type {Map<string, any>} */
    const ch = new Map();
    for (const it of items) {
      const c = ch.get(it.chapter) ?? { chapter: it.chapter, count: 0, done: 0, correct: 0, total: 0, seconds: 0 };
      c.count += 1;
      // A chapter is judged by the first try at each 회차: that is how well I read it cold.
      if (it.first) { c.done += 1; c.correct += it.first.correct; c.total += it.first.total; c.seconds += it.first.seconds; }
      ch.set(it.chapter, c);
    }
    return { title: m.title, code: m.code, subject: m.subject, who, people, preset: Boolean(preset), text: keyText(/** @type {any} */ (rows)), items, chapters: [...ch.values()] };
  },
  async save(/** @type {string} */ userId, /** @type {string} */ materialId, /** @type {unknown} */ text) {
    await ownMaterial(userId, materialId);
    await writeKeys(userId, materialId, parseKeyText(String(text ?? '')));
    return answerActions.keys(userId, materialId);
  },
  /** Grades one sheet and keeps it. */
  async mark(/** @type {string} */ userId, /** @type {string} */ materialId, /** @type {string} */ keyId, /** @type {unknown} */ answers, /** @type {unknown} */ seconds, /** @type {unknown} */ whoRaw = null) {
    const who = await whoOf(userId, whoRaw);
    const key = await one('SELECT id, label, answers, points FROM material_answer_keys WHERE id=$1 AND material_id=$2 AND user_id=$3', [keyId, materialId, userId]);
    if (!key) throw notFound('회차를 찾을 수 없어요.');
    const right = /** @type {number[]} */ (key.answers);
    if (!Array.isArray(answers) || answers.length > right.length) throw badRequest('답이 문항 수와 맞지 않아요.');
    const mine = right.map((_, i) => { const n = Number(answers[i]); return Number.isInteger(n) && n >= 0 && n <= 999 ? n : 0; });
    const correct = mine.reduce((n, a, i) => n + (a && a === right[i] ? 1 : 0), 0);
    const sec = Math.max(0, Math.min(6 * 3600, Math.round(Number(seconds) || 0)));
    // The name marked on the sheet is someone's account name: the record goes to that account.
    if (who) {
      const owners = await many('SELECT id FROM users WHERE display_name=$1 AND id<>$2 LIMIT 2', [who, userId]);
      if (owners.length === 1) {
        const sent = await deliverMark(owners[0].id, userId, materialId, /** @type {any} */ (key), mine, sec);
        return { ...sent, who, sent_to: who };
      }
    }
    const row = await one(
      'INSERT INTO material_answer_marks(id,user_id,material_id,key_id,answers,correct,total,seconds,who) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) RETURNING id, key_id, answers, correct, total, seconds, created_at, who',
      [uuid(), userId, materialId, keyId, JSON.stringify(mine), correct, right.length, sec, who],
    );
    return { ...row, key: right, ...scoreOf(right, key.points, mine) };
  },
  /** Clear the graded 회차 of one book (one person's, by the name marked; none: mine). */
  async clearMarks(/** @type {string} */ userId, /** @type {string} */ materialId, /** @type {unknown} */ whoRaw = null) {
    await ownMaterial(userId, materialId);
    const who = await whoOf(userId, whoRaw);
    const n = await exec('DELETE FROM material_answer_marks WHERE user_id=$1 AND material_id=$2 AND who IS NOT DISTINCT FROM $3', [userId, materialId, who]);
    return { ok: true, removed: n };
  },
  async unmark(/** @type {string} */ userId, /** @type {string} */ markId) {
    if (!(await exec('DELETE FROM material_answer_marks WHERE id=$1 AND user_id=$2', [markId, userId]))) throw notFound('기록을 찾을 수 없어요.');
    return { ok: true };
  },
};

/**
 * PDF text comes in pieces (often one glyph each). Pieces on one line are joined into runs, and a wide gap starts a new
 * run, so each label, heading or "01 ⑤ 02 ③" stretch of a column becomes one item with where it starts.
 * @param {any[]} raw
 */
export function segments(raw) {
  const parts = raw.filter((i) => typeof i.str === 'string' && i.str !== '').map((i) => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0, h: Math.abs(i.transform[3]) || 8 }));
  parts.sort((a, b) => b.y - a.y || a.x - b.x);
  /** @type {{ s: string, x: number, y: number }[]} */
  const out = [];
  /** @type {typeof parts} */
  let line = [];
  const flush = () => {
    line.sort((a, b) => a.x - b.x);
    let cur = null;
    let end = 0;
    for (const q of line) {
      const gap = q.x - end;
      if (cur && gap < q.h * 1.6) cur.s += gap > q.h * 0.18 && !cur.s.endsWith(' ') ? ` ${q.s}` : q.s;
      else { if (cur) out.push(cur); cur = { s: q.s, x: q.x, y: q.y }; }
      end = Math.max(end, q.x + q.w);
    }
    if (cur) out.push(cur);
    line = [];
  };
  for (const q of parts) {
    if (line.length && Math.abs(line[0].y - q.y) > 2.5) flush();
    line.push(q);
  }
  if (line.length) flush();
  return out.map((o) => ({ ...o, s: o.s.replace(/\s+/g, ' ').trim() })).filter((o) => o.s);
}

const LABEL = /^(첫\s*날|\d{1,3}\s*(일\s*째|일\s*차|회|강|번째|차시)|(day|DAY|Day)\s*\d{1,3}|\d{1,3}\s*(day|DAY))$/;

/**
 * Reads a workbook answer page ("정답 한눈에 보기" style: a label per 회차, then "01 ⑤ 02 ③ …") from a PDF that has text.
 * Columns are found from where the labels start; each "번호 정답" pair goes to the label above it in its column.
 * @param {Uint8Array} data
 */
export async function keyTextFromPdf(data) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise;
  /** @type {{ chapter: string, label: string, answers: number[], page: number, x: number, y: number }[]} */
  const found = [];
  for (let p = 1; p <= Math.min(doc.numPages, 30); p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const items = segments(content.items);
    const labels = items.filter((i) => LABEL.test(i.s));
    if (!labels.length) continue;
    const heads = items.filter((i) => /^\d+\s*(주차|단원|장|부|강)/.test(i.s) || /^(PART|Part)\s*\d+/.test(i.s));
    const starts = [...new Set(labels.map((l) => Math.round(l.x)))].sort((a, b) => a - b).filter((x, i, a) => !i || x - a[i - 1] > 15);
    const colOf = (/** @type {number} */ x) => starts.filter((s) => s <= x + 8).pop() ?? starts[0];
    /** @type {Map<string, { col: number, y: number, parts: { s: string, x: number }[] }>} */
    const rows = new Map();
    for (const it of items) {
      if (LABEL.test(it.s) || heads.includes(it)) continue;
      const col = colOf(it.x);
      const key = `${col}|${Math.round(it.y / 3)}`;
      const r = rows.get(key) ?? { col, y: it.y, parts: [] };
      r.parts.push({ s: it.s, x: it.x });
      rows.set(key, r);
    }
    // Each label's lines, top to bottom, read as one text (a pair can wrap across two lines).
    /** @type {Map<any, { y: number, text: string }[]>} */
    const lines = new Map();
    for (const r of rows.values()) {
      const text = r.parts.sort((a, b) => a.x - b.x).map((q) => q.s).join(' ');
      if (!/[①-⑤]/.test(text)) continue;
      const owner = labels.filter((l) => colOf(l.x) === r.col && l.y > r.y + 1).sort((a, b) => a.y - b.y)[0];
      if (!owner) continue;
      lines.set(owner, [...(lines.get(owner) ?? []), { y: r.y, text }]);
    }
    /** @type {Map<any, Map<number, number>>} */
    const byLabel = new Map();
    for (const [owner, ls] of lines) {
      const text = ls.sort((a, b) => b.y - a.y).map((q) => q.text).join(' ');
      const map = new Map();
      for (const m of text.matchAll(/(\d{1,2})\s*([①-⑤])/g)) map.set(Number(m[1]), CIRCLED.indexOf(m[2]) + 1);
      byLabel.set(owner, map);
    }
    for (const [l, map] of byLabel) {
      const max = Math.max(...map.keys());
      if (!max || max > 100) continue;
      const head = heads.filter((h) => h.y > l.y && colOf(h.x) === colOf(l.x)).sort((a, b) => a.y - b.y)[0];
      const title = head ? [head, ...items.filter((i) => Math.abs(i.y - head.y) < 3 && i.x > head.x && i.x - head.x < 260 && !heads.includes(i))].sort((a, b) => a.x - b.x).map((i) => i.s).join(' ') : '';
      found.push({ chapter: title.slice(0, 80), label: l.s.replace(/\s+/g, ''), answers: Array.from({ length: max }, (_, i) => map.get(i + 1) ?? 0), page: p, x: colOf(l.x), y: l.y });
    }
  }
  if (!found.length) throw badRequest('이 PDF에서 정답을 읽지 못했어요. 글자가 들어 있는 PDF인지 확인해 주세요.');
  const num = (/** @type {string} */ s) => (/^첫/.test(s) ? 1 : Number((/\d+/.exec(s) ?? ['9999'])[0]));
  found.sort((a, b) => num(a.label) - num(b.label) || a.page - b.page || a.x - b.x || b.y - a.y);
  return keyText(found);
}

/**
 * One exam's answers from its answer sheet PDF. Two layouts are read: "번호 정답" pairs ("1 ③ 2 ⑤", "1. ③"),
 * and a table where a row of question numbers sits over a row of answers. Answers may be circled (③) or plain digits in
 * the table. The longest run that counts 1, 2, 3 … without a gap wins.
 * @param {Uint8Array} data
 */
export async function answersFromPdf(data) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise;
  /** @type {Map<number, number>} */
  const got = new Map();
  for (let p = 1; p <= Math.min(doc.numPages, 10); p++) {
    const page = await doc.getPage(p);
    const content = await page.getTextContent();
    const runs = segments(content.items);
    // Lines, top to bottom; each a list of runs left to right.
    /** @type {{ y: number, cells: { s: string, x: number }[] }[]} */
    const lines = [];
    for (const r of runs) {
      const l = lines.find((q) => Math.abs(q.y - r.y) < 3);
      if (l) l.cells.push(r); else lines.push({ y: r.y, cells: [r] });
    }
    lines.sort((a, b) => b.y - a.y);
    for (const l of lines) l.cells.sort((a, b) => a.x - b.x);
    // "1 ③ 2 ⑤" pairs anywhere in the text.
    const text = lines.map((l) => l.cells.map((c) => c.s).join(' ')).join('\n');
    for (const m of text.matchAll(/(?:^|[^\d])(\d{1,3})\s*[.)번]?\s*([①-⑤])/g)) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 100 && !got.has(n)) got.set(n, CIRCLED.indexOf(m[2]) + 1);
    }
    // A row of numbers with the answers in the row under it, matched by column.
    for (let i = 0; i + 1 < lines.length; i++) {
      const nums = lines[i].cells.flatMap((c) => c.s.split(/\s+/).map((w) => ({ w, x: c.x }))).filter((q) => /^\d{1,3}$/.test(q.w));
      if (nums.length < 5 || nums.length < lines[i].cells.length * 0.6) continue;
      const below = lines[i + 1].cells.flatMap((c) => c.s.replace(/[①-⑤]/g, (ch) => ` ${CIRCLED.indexOf(ch) + 1} `).trim().split(/\s+/));
      const ans = below.filter((w) => /^[1-5]$/.test(w)).map(Number);
      if (ans.length !== nums.length) continue;
      nums.forEach((q, k) => { const n = Number(q.w); if (n >= 1 && n <= 100 && !got.has(n)) got.set(n, ans[k]); });
    }
  }
  let end = 0;
  while (got.has(end + 1)) end += 1;
  if (end < 5) throw badRequest('이 PDF에서 정답을 읽지 못했어요. 정답을 직접 붙여 넣어 주세요.');
  return Array.from({ length: end }, (_, i) => got.get(i + 1) ?? 0);
}
