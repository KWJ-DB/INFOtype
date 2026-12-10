// @ts-check
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, HttpError, notFound } from '../lib/errors.js';
import { parse, z, zInt, zText } from '../lib/validate.js';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { dropMock, loadMock, saveMock } from '../lib/mockStore.js';
import { parseKeyPdf } from '../lib/keypdf.js';
import { randomMaterialCode } from './materials.js';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import bwipjs from 'bwip-js';
import { unzipSync } from 'fflate';
import { buildWrongNote, locateQuestions, questionPdf, regionFor } from '../lib/wrongNote.js';

const router = Router();
const schema = z.object({
  title: zText(160).min(1),
  subject: zText(40).default(''),
  grade: zInt(1, 3).default(3),
  exam_year: zInt(2000, 2100),
  exam_month: zInt(0, 12).default(0),
  source_url: z.string().max(1000).default(''),
  answer_url: z.string().max(1000).default(''),
  answer_key: z.array(zInt(0, 999)).max(100).default([]),
  answers: z.array(zInt(0, 999)).max(100).default([]),
  key_type: z.enum(['홀수', '짝수', '공통']).optional(),
  key_elective: zInt(0, 9).optional(),
  material_id: z.union([z.string().uuid(), z.null()]).optional(),
  // Accept an actual ISO calendar date (YYYY-MM-DD), not a literal "\\d" sequence.
  scheduled_date: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.null()]).default(null),
  score: z.union([z.number().min(0).max(100), z.null()]).optional(),
  completed_at: z.union([z.string().datetime({ offset: true }), z.null()]).optional(),
});

router.get('/', async (req, res) => {
  void expandAllZips(req.session.userId).catch(() => undefined);
  res.json(await many('SELECT m.*, (SELECT code FROM materials WHERE id=m.material_id) AS material_code FROM mock_exam_records m WHERE m.user_id=$1 ORDER BY m.updated_at DESC, m.scheduled_date DESC NULLS LAST', [req.session.userId]));
});
router.post('/', async (req, res) => {
  const b = parse(schema, req.body);
  if (b.source_url && !b.source_url.toLowerCase().startsWith('https://')) throw badRequest('시험지 링크는 https 주소만 사용할 수 있어요.');
  const id = uuid();
  const row = await one(
    `INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,source_url,answer_key,answers,scheduled_date,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,now()) RETURNING *`,
    [id, req.session.userId, b.title, b.subject, b.grade, b.exam_year, b.exam_month, b.source_url, JSON.stringify(b.answer_key), JSON.stringify(b.answers), b.scheduled_date],
  );
  res.status(201).json(row);
});
/** Official listing page per 학년 (EBSi); the exam files themselves stay with the publisher. */
const EBSI = { 1: 'D100', 2: 'D200', 3: 'D300' };
const bulkSchema = z.object({
  grades: z.array(zInt(1, 3)).min(1).max(3),
  years: z.array(zInt(2000, 2100)).min(1).max(12),
  months: z.array(zInt(3, 11)).min(1).max(7),
  subjects: z.array(zText(40).min(1)).min(1).max(8),
});
/** Register a whole run of past exams at once (title, link and slot only), skipping the ones already there. */
router.post('/bulk', async (req, res) => {
  const b = parse(bulkSchema, req.body);
  const jobs = [];
  for (const grade of b.grades) for (const year of b.years) for (const month of b.months) {
    if (month === 11 && grade !== 3) continue;
    if ([4, 7, 10].includes(month) && grade !== 3) continue;
    for (const subject of b.subjects) jobs.push({ grade, year, month, subject });
  }
  if (jobs.length > 400) throw badRequest('한 번에 400개까지만 등록할 수 있어요. 범위를 줄여 주세요.');
  const have = new Set((await many('SELECT title FROM mock_exam_records WHERE user_id=$1', [req.session.userId])).map((r) => r.title));
  let added = 0;
  for (const j of jobs) {
    const title = `${j.year}년 ${j.month}월 고${j.grade} ${j.month === 6 || j.month === 9 ? '모의평가' : j.month === 11 && j.grade === 3 ? '수능' : '학력평가'} ${j.subject}`;
    if (have.has(title)) continue;
    await exec(
      `INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,source_url,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,now())`,
      [uuid(), req.session.userId, title, j.subject, j.grade, j.year, j.month, `https://www.ebsi.co.kr/ebs/xip/xipc/previousPaperList.ebs?targetCd=${EBSI[/** @type {1|2|3} */ (j.grade)]}`],
    );
    added++;
  }
  res.status(201).json({ added, skipped: jobs.length - added });
});
const KICE = 'https://www.suneung.re.kr';
const kiceFile = (/** @type {string} */ id) => `${KICE}/boardCnts/fileDown.do?fileSeq=${id}`;
/** Read one page of the 평가원 기출 board: [학년도, 월, 영역, 문제지 링크, 정답표 링크]. */
async function kicePage(/** @type {number} */ board, /** @type {number} */ page) {
  const url = `${KICE}/boardCnts/list.do?type=default&page=${page}&m=0403&boardID=${board}&s=suneung`;
  /** @type {Response | null} */ let r = null;
  for (let i = 0; i < 3 && !r?.ok; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 800 * i));
    r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (INFOtype)' }, signal: AbortSignal.timeout(25_000) }).catch(() => null);
  }
  // 424, not 502: a 502 here would look like our own server being down.
  if (!r?.ok) throw new HttpError(424, '평가원 사이트가 응답하지 않아요. 잠시 뒤 다시 눌러 주세요.', { code: 'UPSTREAM' });
  const html = await r.text();
  const out = [];
  for (const row of html.match(/<tr onMouseOver[\s\S]*?<\/tr>/g) ?? []) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
    const files = [...row.matchAll(/fn_fileDown\('([0-9a-f]+)'\);" title='([^']*)'/g)].map((m) => ({ id: m[1], name: m[2] }));
    const mock = board === 1500236;
    const year = Number(cells[1]);
    const month = mock ? Number(String(cells[2]).replace('월', '')) : 11;
    const subject = String(cells[mock ? 3 : 2] ?? '');
    const paper = files.find((f) => /문제지/.test(f.name));
    const key = files.find((f) => /정답표/.test(f.name));
    if (year && subject && paper) out.push({ year, month, subject, paper: kiceFile(paper.id), key: key ? kiceFile(key.id) : '' });
  }
  return out;
}
const kiceSchema = z.object({ years: z.array(zInt(2015, 2100)).min(1).max(12), csat: z.boolean().default(true), mock: z.boolean().default(true) });
/** @type {Map<string, { total: number, done: number, running: boolean }>} */
const jobs = new Map();

async function kiceDownload(/** @type {string} */ url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (INFOtype)' }, signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`download ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}
/** Keep the original files (Drive, or our storage) so the paper prints without the answers, and read the answer table. */
async function storeFiles(/** @type {string} */ userId, /** @type {string} */ id, /** @type {string} */ paper, /** @type {string} */ key) {
  const isZip = (/** @type {Buffer} */ b) => b.subarray(0, 2).toString() === 'PK';
  const row = await one('SELECT * FROM mock_exam_records WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!row) return;
  const p = await kiceDownload(paper);
  const k = key ? await kiceDownload(key) : null;
  // A 탐구/제2외국어 bundle: unpack straight from memory into one exam per subject.
  if (isZip(p)) {
    const made = await unpackBundle(userId, row, new Uint8Array(p), k && isZip(k) ? new Uint8Array(k) : null);
    if (made) await exec('DELETE FROM mock_exam_records WHERE id=$1 AND user_id=$2', [id, userId]);
    return;
  }
  const paperObject = await saveMock(userId, `mock/${userId}/${id}-paper.pdf`, `${row.title} 문제지.pdf`, p, 'application/pdf');
  let keyObject = '';
  /** @type {any} */ let table = null;
  if (k && !isZip(k)) {
    keyObject = await saveMock(userId, `mock/${userId}/${id}-key.pdf`, `${row.title} 정답표.pdf`, k, 'application/pdf');
    table = await parseKeyPdf(new Uint8Array(k)).catch(() => null);
  }
  /** @type {number[]} */ let answerKey = [];
  if (table?.length) answerKey = buildKey(table, '홀수', 0);
  await exec(
    `UPDATE mock_exam_records SET paper_object=$3, key_object=$4, key_table=$5::jsonb, answer_key=CASE WHEN $6::jsonb='[]'::jsonb THEN answer_key ELSE $6::jsonb END, updated_at=now() WHERE id=$1 AND user_id=$2`,
    [id, userId, paperObject, keyObject, table ? JSON.stringify(table) : null, JSON.stringify(answerKey)],
  );
}
/** Register one exam per subject from a 탐구/제2외국어/직업탐구 bundle. Reads one file at a time to keep memory low. */
async function unpackBundle(/** @type {string} */ userId, /** @type {any} */ row, /** @type {Uint8Array} */ paperZip, /** @type {Uint8Array | null} */ keyZip) {
  const base = (/** @type {string} */ n) => n.split('/').pop() ?? n;
  const names = (/** @type {Uint8Array} */ z) => { /** @type {string[]} */ const out = []; unzipSync(z, { filter: (f) => { out.push(f.name); return false; } }); return out; };
  const pick = (/** @type {Uint8Array} */ z, /** @type {string} */ name) => unzipSync(z, { filter: (f) => f.name === name })[name];
  const keyNames = keyZip ? names(keyZip) : [];
  const prefix = row.title.endsWith(row.subject) ? row.title.slice(0, row.title.length - row.subject.length) : `${row.title} `;
  const have = new Set((await many('SELECT title FROM mock_exam_records WHERE user_id=$1', [userId])).map((r) => r.title));
  let made = 0;
  for (const name of names(paperZip)) {
    const m = /^(\d+)\s*(.+?)_문제\.pdf$/i.exec(base(name));
    if (!m) continue;
    const title = `${prefix}${m[2]}`;
    if (have.has(title)) continue;
    have.add(title);
    const cid = uuid();
    const paperObject = await saveMock(userId, `mock/${userId}/${cid}-paper.pdf`, `${title} 문제지.pdf`, Buffer.from(pick(paperZip, name)), 'application/pdf');
    const keyName = keyNames.find((n) => base(n).startsWith(m[1]) && /\.pdf$/i.test(n));
    const keyBytes = keyName && keyZip ? pick(keyZip, keyName) : null;
    let keyObject = '';
    /** @type {any} */ let table = null;
    let answerKey = /** @type {number[]} */ ([]);
    if (keyBytes) {
      keyObject = await saveMock(userId, `mock/${userId}/${cid}-key.pdf`, `${title} 정답표.pdf`, Buffer.from(keyBytes), 'application/pdf');
      table = await parseKeyPdf(new Uint8Array(keyBytes)).catch(() => null);
      if (table?.length) answerKey = buildKey(table, '홀수', 0);
    }
    await exec(
      `INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,source_url,answer_url,paper_object,key_object,key_table,answer_key,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::jsonb,now())`,
      [cid, userId, title, m[2], row.grade, row.exam_year, row.exam_month, row.source_url, row.answer_url, paperObject, keyObject, table ? JSON.stringify(table) : null, JSON.stringify(answerKey)],
    );
    made++;
  }
  return made;
}
/** An older entry that kept the bundle itself: unpack it and drop the bundle. */
async function expandZip(/** @type {string} */ userId, /** @type {string} */ id) {
  const row = await one('SELECT * FROM mock_exam_records WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!row?.paper_object?.endsWith('.zip')) return 0;
  const p = await loadMock(userId, row.paper_object);
  if (!p) return 0;
  const k = row.key_object?.endsWith('.zip') ? await loadMock(userId, row.key_object) : null;
  const made = await unpackBundle(userId, row, new Uint8Array(p), k ? new Uint8Array(k) : null);
  if (made) {
    await dropMock(userId, row.paper_object);
    await dropMock(userId, row.key_object);
    await exec('DELETE FROM mock_exam_records WHERE id=$1 AND user_id=$2', [id, userId]);
  }
  return made;
}
/** Expand every zip bundle already stored for this user (runs once in the background). */
async function expandAllZips(/** @type {string} */ userId) {
  if (jobs.get(userId)?.running) return;
  const rows = await many(`SELECT id FROM mock_exam_records WHERE user_id=$1 AND paper_object LIKE '%.zip'`, [userId]);
  if (!rows.length) return;
  const job = { total: rows.length, done: 0, running: true };
  jobs.set(userId, job);
  for (const r of rows) { await expandZip(userId, r.id).catch(() => undefined); job.done++; }
  job.running = false;
}
/** One answer list from a parsed table: the common columns plus one elective (선택과목) column group. */
export function buildKey(/** @type {{ type: string, columns: { x: number, map: Record<string, number> }[] }[]} */ table, /** @type {string} */ type, /** @type {number} */ elective) {
  const page = table.find((t) => t.type === type) ?? table[0];
  if (!page) return [];
  const cols = page.columns;
  /** @type {Record<number, number>} */ const all = {};
  // A column group starts a new run of question numbers: columns whose numbers continue (or restart at the same first number) form the elective alternatives.
  const sorted = cols.map((c) => ({ x: c.x, nums: Object.keys(c.map).map(Number).sort((a, b) => a - b), map: c.map }));
  const common = []; const electives = [];
  for (const c of sorted) {
    const first = c.nums[0];
    const dup = sorted.some((o) => o !== c && o.nums[0] === first && o.x !== c.x);
    (dup ? electives : common).push(c);
  }
  for (const c of common) for (const n of c.nums) all[n] = c.map[n];
  const pick = electives[Math.min(elective, Math.max(0, electives.length - 1))];
  if (pick) for (const n of pick.nums) all[n] = pick.map[n];
  const max = Math.max(0, ...Object.keys(all).map(Number));
  return Array.from({ length: max }, (_, i) => all[i + 1] ?? 0);
}

/** Register 수능 and 6·9월 모의평가 papers from the 평가원 board, keep their files, and read the answers (runs in the background). */
router.post('/import-kice', async (req, res) => {
  const b = parse(kiceSchema, req.body);
  const userId = req.session.userId;
  if (jobs.get(userId)?.running) return res.status(202).json({ running: true, ...jobs.get(userId) });
  const lowest = Math.min(...b.years);
  const want = new Set(b.years);
  const have = new Set((await many('SELECT title FROM mock_exam_records WHERE user_id=$1', [userId])).map((r) => r.title));
  /** @type {{ id: string, paper: string, key: string }[]} */ const queue = [];
  for (const [on, board] of /** @type {[boolean, number][]} */ ([[b.csat, 1500234], [b.mock, 1500236]])) {
    if (!on) continue;
    for (let page = 1; page <= 40; page++) {
      const rows = await kicePage(board, page).catch((e) => { if (queue.length) return []; throw e; });
      if (!rows.length) break;
      for (const r of rows) {
        if (!want.has(r.year)) continue;
        const title = `${r.year}학년도 ${board === 1500234 ? '수능' : `${r.month}월 모의평가`} ${r.subject}`;
        if (have.has(title)) continue;
        have.add(title);
        const id = uuid();
        await exec(
          `INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,source_url,answer_url,updated_at) VALUES($1,$2,$3,$4,3,$5,$6,$7,$8,now())`,
          [id, userId, title, r.subject, r.year - 1, r.month, r.paper, r.key],
        );
        queue.push({ id, paper: r.paper, key: r.key });
      }
      if (Math.min(...rows.map((r) => r.year)) < lowest) break;
    }
  }
  const job = { total: queue.length, done: 0, running: queue.length > 0 };
  jobs.set(userId, job);
  res.status(202).json({ added: queue.length, ...job });
  // Fetch the files one at a time (small servers run out of memory on the big zips) after answering.
  void (async () => {
    const work = [...queue];
    await Promise.all(Array.from({ length: 1 }, async () => {
      for (let item = work.shift(); item; item = work.shift()) {
        await storeFiles(userId, item.id, item.paper, item.key).catch(() => undefined);
        job.done++;
      }
    }));
    job.running = false;
  })();
});
router.get('/import-kice/status', (req, res) => res.json(jobs.get(req.session.userId) ?? { total: 0, done: 0, running: false }));

/** The label address printed as a QR: scanning it starts this paper's sitting. */
async function labelFor(/** @type {string} */ userId, /** @type {string} */ code) {
  const u = await one('SELECT calendar_token FROM users WHERE id=$1', [userId]);
  return `${config.baseUrl}/s/${u?.calendar_token}?c=${encodeURIComponent(code)}`;
}
const KICE_FILE = /^https:\/\/www\.suneung\.re\.kr\/boardCnts\/fileDown\.do\?fileSeq=/;
/** One printable PDF: the paper (barcode stamped on its first page, QR on the answer card) followed by the answer card. */
async function buildPrintPdf(/** @type {any} */ row, /** @type {string} */ labelUrl, /** @type {string} */ code) {
  const omr = row.omr_object ? await loadMock(row.user_id, row.omr_object) : null;
  const paperBytes = row.paper_object && row.paper_object.endsWith('.pdf') ? await loadMock(row.user_id, row.paper_object) : null;
  const doc = paperBytes ? await PDFDocument.load(paperBytes, { ignoreEncryption: true }) : await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  const barPng = await bwipjs.toBuffer({ bcid: 'code128', text: code, scale: 4, height: 12, includetext: false, paddingwidth: 6, paddingheight: 2, backgroundcolor: 'FFFFFF' });
  const bar = await doc.embedPng(barPng);
  /** Paper: a barcode box (code printed under it) at the top right of page 1. */
  const stampBarcode = (/** @type {import('pdf-lib').PDFPage} */ page, /** @type {number} */ x, /** @type {number} */ y) => {
    const w = 118, h = 40;
    page.drawRectangle({ x, y, width: w, height: h, color: rgb(1, 1, 1), borderColor: rgb(0, 0, 0), borderWidth: 0.8 });
    page.drawImage(bar, { x: x + 4, y: y + 13, width: w - 8, height: h - 17 });
    page.drawText(code, { x: x + 6, y: y + 4, size: 7, font, color: rgb(0, 0, 0) });
  };

  if (paperBytes) {
    const first = doc.getPage(0);
    const { width, height } = first.getSize();
    stampBarcode(first, width - 118 - 14, height - 40 - 14);
  }
  if (omr) {
    const img = await doc.embedPng(omr);
    const page = doc.addPage([841.89, 595.28]);
    page.drawImage(img, { x: 0, y: 0, width: 841.89, height: 595.28 });
  } else if (!paperBytes) throw badRequest('인쇄할 파일이 없어요.');
  return Buffer.from(await doc.save());
}
/** Make sure the paper's files are on our storage (older entries only hold the link). */
async function ensureStored(/** @type {string} */ userId, /** @type {any} */ row) {
  if (row.paper_object || !KICE_FILE.test(row.source_url || '')) return row;
  await storeFiles(userId, row.id, row.source_url, KICE_FILE.test(row.answer_url || '') ? row.answer_url : '');
  return one('SELECT * FROM mock_exam_records WHERE id=$1', [row.id]);
}
/** The answer card picture, drawn by the browser, kept for printing. */
router.post('/:id/omr-image', async (req, res) => {
  const b = parse(z.object({ png: z.string().min(100).max(5_000_000) }), req.body);
  const row = await one('SELECT id, omr_object FROM mock_exam_records WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!row) throw notFound('모의고사를 찾을 수 없어요.');
  const buf = Buffer.from(b.png.replace(/^data:image\/png;base64,/, ''), 'base64');
  if (buf.subarray(1, 4).toString() !== 'PNG') throw badRequest('PNG 그림이 아니에요.');
  const full = await one('SELECT title FROM mock_exam_records WHERE id=$1', [row.id]);
  const object = await saveMock(req.session.userId, `mock/${req.session.userId}/${row.id}-omr.png`, `${full?.title ?? '모의고사'} OMR.png`, buf, 'image/png');
  if (row.omr_object && row.omr_object !== object) await dropMock(req.session.userId, row.omr_object);
  await exec('UPDATE mock_exam_records SET omr_object=$3 WHERE id=$1 AND user_id=$2', [row.id, req.session.userId, object]);
  res.json({ ok: true });
});
/** 출력: puts the paper in 자료함 (with its code), and returns a link to paper + QR + answer card as one PDF. */
router.post('/:id/print', async (req, res) => {
  const userId = req.session.userId;
  let row = await one('SELECT * FROM mock_exam_records WHERE id=$1 AND user_id=$2', [req.params.id, userId]);
  if (!row) throw notFound('모의고사를 찾을 수 없어요.');
  row = await ensureStored(userId, row);
  if (!row) throw notFound('모의고사 파일을 불러오지 못했어요.');
  let code = row.material_id ? (await one('SELECT code FROM materials WHERE id=$1 AND user_id=$2', [row.material_id, userId]))?.code : null;
  if (!code) {
    for (let i = 0; i < 8 && !code; i++) {
      const id = uuid();
      const made = await one(`INSERT INTO materials(id,user_id,kind,code,title,subject,received_on) VALUES($1,$2,'print',$3,$4,$5,CURRENT_DATE) ON CONFLICT (user_id, code) DO NOTHING RETURNING id, code`, [id, userId, randomMaterialCode(), row.title, row.subject]);
      if (made) { code = made.code; await exec('UPDATE mock_exam_records SET material_id=$3 WHERE id=$1 AND user_id=$2', [row.id, userId, made.id]); }
    }
    if (!code) throw badRequest('코드를 만들지 못했어요. 다시 시도해 주세요.');
  }
  const exp = Date.now() + 15 * 60_000;
  res.json({ url: `/api/mock-files/${row.id}/print?e=${exp}&s=${sign(row.id, 'print', exp)}`, code, label: await labelFor(userId, code), startUrl: `${config.baseUrl}/mock-exams?grade=${row.id}`, hasPaper: Boolean(row.paper_object && row.paper_object.endsWith('.pdf')) });
});
const sign = (/** @type {string} */ id, /** @type {string} */ kind, /** @type {number} */ exp) => crypto.createHmac('sha256', config.sessionSecret).update(`${id}:${kind}:${exp}`).digest('hex').slice(0, 32);
/** A short-lived link to a stored file that works without signing in (for opening it in Safari from the home-screen app). */
router.post('/:id/link/:kind', async (req, res) => {
  const id = String(req.params.id ?? '');
  const kind = req.params.kind === 'key' ? 'key' : 'paper';
  const row = await one(`SELECT ${kind}_object AS o FROM mock_exam_records WHERE id=$1 AND user_id=$2`, [id, req.session.userId]);
  if (!row?.o) throw notFound('저장된 파일이 없어요.');
  const exp = Date.now() + 10 * 60_000;
  res.json({ url: `/api/mock-files/${id}/${kind}?e=${exp}&s=${sign(id, kind, exp)}` });
});
/** Public handler for those signed links (mounted outside /api). */
export async function serveMockFile(/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res) {
  const id = String(req.params.id ?? '');
  const kind = String(req.params.kind ?? '');
  if (id === 'note') return serveNote(kind, res);
  const exp = Number(req.query.e);
  const ok = (kind === 'paper' || kind === 'key' || kind === 'print') && exp > Date.now() && crypto.timingSafeEqual(Buffer.from(sign(id, kind, exp)), Buffer.from(String(req.query.s ?? '').padEnd(32, '-').slice(0, 32)));
  if (!ok) return void res.status(403).send('링크가 만료됐어요.');
  if (kind === 'print') {
    const full = await one('SELECT * FROM mock_exam_records WHERE id=$1', [id]);
    if (!full) return void res.status(404).send('파일이 없어요.');
    const code = full.material_id ? (await one('SELECT code FROM materials WHERE id=$1', [full.material_id]))?.code ?? '' : '';
    const pdf = await buildPrintPdf(full, await labelFor(full.user_id, code), code).catch(() => null);
    if (!pdf) return void res.status(404).send('인쇄 파일을 만들지 못했어요.');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(`${full.title} 인쇄용.pdf`)}`);
    res.setHeader('Cache-Control', 'private, no-store');
    return void res.send(pdf);
  }
  const row = await one(`SELECT ${kind}_object AS o, title, user_id FROM mock_exam_records WHERE id=$1`, [id]);
  if (!row?.o) return void res.status(404).send('파일이 없어요.');
  const body = await loadMock(row.user_id, row.o);
  if (!body) return void res.status(404).send('파일이 없어요.');
  const zip = row.o.endsWith('.zip');
  res.setHeader('Content-Type', zip ? 'application/zip' : 'application/pdf');
  res.setHeader('Content-Disposition', `${zip ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(`${row.title}${kind === 'key' ? ' 정답표' : ''}.${zip ? 'zip' : 'pdf'}`)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(body);
}
const sendFile = async (/** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res, /** @type {'paper' | 'key'} */ kind) => {
  const row = await one(`SELECT ${kind}_object AS o, title FROM mock_exam_records WHERE id=$1 AND user_id=$2`, [req.params.id, req.session.userId]);
  if (!row?.o) throw notFound('저장된 파일이 없어요.');
  const body = await loadMock(req.session.userId, row.o);
  if (!body) throw notFound('저장된 파일이 없어요.');
  const zip = row.o.endsWith('.zip');
  res.setHeader('Content-Type', zip ? 'application/zip' : 'application/pdf');
  res.setHeader('Content-Disposition', `${zip ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(`${row.title}${kind === 'key' ? ' 정답표' : ''}.${zip ? 'zip' : 'pdf'}`)}`);
  res.send(body);
};
router.get('/:id/paper', (req, res) => sendFile(req, res, 'paper'));
router.get('/:id/key-file', (req, res) => sendFile(req, res, 'key'));
/** Recompute the answer list when the 문형 / 선택과목 choice changes. */
router.post('/:id/key', async (req, res) => {
  const b = parse(z.object({ key_type: z.enum(['홀수', '짝수', '공통']), key_elective: zInt(0, 9) }), req.body);
  const row = await one('SELECT key_table FROM mock_exam_records WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (!row) throw notFound('모의고사를 찾을 수 없어요.');
  if (!row.key_table) throw badRequest('읽어 둔 정답표가 없어요.');
  const key = buildKey(row.key_table, b.key_type, b.key_elective);
  res.json(await one('UPDATE mock_exam_records SET answer_key=$3::jsonb, key_type=$4, key_elective=$5, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *', [req.params.id, req.session.userId, JSON.stringify(key), b.key_type, b.key_elective]));
});
/** Start once, on the server, so every device shares the same exam clock. */
router.post('/:id/start', async (req, res) => {
  const row = await one(
    `UPDATE mock_exam_records
        SET started_at=COALESCE(started_at,now()), updated_at=now()
      WHERE id=$1 AND user_id=$2 AND completed_at IS NULL
      RETURNING id, subject, title, answer_key, answers, started_at, completed_at`,
    [req.params.id, req.session.userId],
  );
  if (!row) {
    const existing = await one('SELECT id, started_at, completed_at FROM mock_exam_records WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
    if (!existing) throw notFound('모의고사를 찾을 수 없어요.');
    return res.json({ ...existing, expired: true, duration_minutes: 0 });
  }
  const duration = row.title.startsWith('오답 노트')
    ? Math.max(5, Math.ceil((row.answer_key ?? []).filter((a) => a).length * ({국어:2,수학:3.5,영어:1.5}[row.subject] ?? 1.5)))
    : ({국어:80,수학:100,영어:70,한국사:30}[row.subject] ?? 30);
  res.json({ ...row, duration_minutes: duration, expired: Date.now() >= new Date(row.started_at).getTime() + duration*60_000 });
});
router.patch('/:id', async (req, res) => {
  const b = parse(schema.partial(), req.body);
  const fields = Object.keys(b);
  if (!fields.length) throw badRequest('수정할 내용이 없어요.');
  const allowed = new Set(['title','subject','grade','exam_year','exam_month','source_url','answer_url','answer_key','answers','key_type','key_elective','material_id','scheduled_date','score','completed_at']);
  const sets = [];
  const values = [req.params.id, req.session.userId];
  for (const key of fields) {
    if (!allowed.has(key)) continue;
    values.push(['answer_key','answers'].includes(key) ? JSON.stringify(b[key]) : b[key]);
    sets.push(`${key}=$${values.length}${['answer_key','answers'].includes(key) ? '::jsonb' : ''}`);
  }
  const row = await one(`UPDATE mock_exam_records SET ${sets.join(',')}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, values);
  if (!row) throw notFound('모의고사를 찾을 수 없어요.');
  if (b.completed_at && row.started_at) await recordExamTime(req.session.userId, row).catch(() => undefined);
  res.json(row);
});

/**
 * A mock exam solved on its own page (no book sitting running) still counts as study time, so it shows in the planner's
 * timetable and 순공시간: from when the exam started to when it was handed in, under its linked task when there is one.
 * A sitting for the same book records the time itself when it finishes, so then nothing is added here.
 */
/** Exams handed in around this day that have no study time yet (solved before this was recorded) get it now. */
export async function backfillExamTime(/** @type {string} */ userId, /** @type {string} */ date) {
  const rows = await many(
    `SELECT * FROM mock_exam_records WHERE user_id=$1 AND started_at IS NOT NULL AND completed_at IS NOT NULL
        AND completed_at >= (($2::date - 1)::timestamp AT TIME ZONE 'Asia/Seoul')
        AND completed_at < (($2::date + 2)::timestamp AT TIME ZONE 'Asia/Seoul')`,
    [userId, date],
  );
  for (const r of rows) await recordExamTime(userId, r).catch(() => undefined);
}

async function recordExamTime(/** @type {string} */ userId, /** @type {any} */ row) {
  if (row.material_id && (await one('SELECT 1 FROM material_sessions WHERE user_id=$1 AND material_id=$2 AND ended_at IS NULL', [userId, row.material_id]))) return;
  const started = new Date(row.started_at);
  const ended = new Date(row.completed_at);
  const minutes = Math.round((ended.getTime() - started.getTime()) / 60000);
  if (!(minutes >= 1) || minutes > 300) return;
  // Already counted: any recorded sitting overlapping the exam (a book sitting, or this same exam recorded before).
  if (await one(`SELECT 1 FROM study_sessions WHERE user_id=$1 AND mode<>'manual' AND started_at < $3 AND ended_at > $2`, [userId, started, ended])) return;
  const { studyDate } = await import('../lib/dates.js');
  const { getUser, userSettings } = await import('../lib/accounts.js');
  const { withDefaults } = await import('./me.js');
  const { carveFromDay } = await import('../lib/greenlamp.js');
  const day = studyDate(started, withDefaults(userSettings(await getUser(userId))).dayResetHour);
  const task = await one(
    `SELECT id FROM tasks WHERE user_id=$1 AND (($2::uuid IS NOT NULL AND (material_id=$2 OR $2 = ANY(material_ids))) OR title ILIKE '%' || $3 || '%')
      ORDER BY abs(due_date - $4::date), completed DESC LIMIT 1`,
    [userId, row.material_id ?? null, String(row.title || '').slice(0, 40), day],
  );
  await one(
    `INSERT INTO study_sessions(id,user_id,subject,task_id,started_at,ended_at,minutes,date,mode) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'stopwatch') RETURNING id`,
    [uuid(), userId, row.subject || '', task?.id ?? null, started, ended, minutes, day],
  );
  await carveFromDay(userId, day, minutes);
}
/** Every question answered wrong in a graded exam. */
async function wrongItems(/** @type {string} */ userId) {
  const rows = await many(`SELECT id, title, subject, grade, exam_year, exam_month, answer_key, answers, wrong, key_type, key_elective, paper_object, completed_at FROM mock_exam_records WHERE user_id=$1 AND completed_at IS NOT NULL ORDER BY grade, subject, exam_year DESC, exam_month DESC`, [userId]);
  const out = [];
  for (const r of rows) {
    const key = /** @type {number[]} */ (r.answer_key ?? []), mine = /** @type {number[]} */ (r.answers ?? []);
    const typed = /** @type {number[]} */ (r.wrong ?? []);
    if (!key.some(Boolean) && typed.length) { for (const q of typed) out.push({ id: r.id, title: r.title, subject: r.subject, grade: r.grade, exam_year: r.exam_year, exam_month: r.exam_month, q, answer: 0, mine: 0, hasPaper: false }); continue; }
    key.forEach((a, i) => { if (a && mine[i] !== a) out.push({ id: r.id, title: r.title, subject: r.subject, grade: r.grade, exam_year: r.exam_year, exam_month: r.exam_month, q: i + 1, answer: a, mine: mine[i] ?? 0, hasPaper: Boolean(r.paper_object?.endsWith('.pdf')) && !String(r.title).startsWith('오답 노트') }); });
  }
  return out;
}
router.get('/wrong', async (req, res) => res.json(await wrongItems(req.session.userId)));
/**
 * 점수 기록: one exam already taken — subject, 학년, year, month, score and the numbers got wrong — saved as a done
 * record (no paper needed); it counts in 학습 조언 and the 오답 list.
 */
router.post('/record', async (req, res) => {
  const b = parse(z.object({
    subject: zText(40).min(1), grade: zInt(1, 3), exam_year: zInt(2000, 2100), exam_month: zInt(0, 12),
    score: z.number().min(0).max(100), wrong: z.array(zInt(1, 100)).max(100).default([]),
  }), req.body);
  const wrong = [...new Set(b.wrong)].sort((x, y) => x - y);
  const title = `고${b.grade} ${b.exam_year}년${b.exam_month ? ` ${b.exam_month}월` : ''} ${b.subject}`;
  const dup = await one(`SELECT id FROM mock_exam_records WHERE user_id=$1 AND subject=$2 AND grade=$3 AND exam_year=$4 AND exam_month=$5 ORDER BY updated_at DESC LIMIT 1`, [req.session.userId, b.subject, b.grade, b.exam_year, b.exam_month]);
  const row = dup
    ? await one(`UPDATE mock_exam_records SET score=$3, wrong=$4::jsonb, completed_at=COALESCE(completed_at, now()), updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [dup.id, req.session.userId, b.score, JSON.stringify(wrong)])
    : await one(`INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,score,wrong,completed_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,now(),now()) RETURNING *`, [uuid(), req.session.userId, title, b.subject, b.grade, b.exam_year, b.exam_month, b.score, JSON.stringify(wrong)]);
  res.status(dup ? 200 : 201).json(row);
});

/** Recently opened papers with their question map, so flipping through 오답 does not re-download each time. */
/** @type {Map<string, { at: number, bytes: Uint8Array, sets: any, type: string, elective: number }>} */
const paperCache = new Map();
async function paperFor(/** @type {string} */ userId, /** @type {string} */ id) {
  const hit = paperCache.get(id);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  const row = await one('SELECT paper_object, key_type, key_elective FROM mock_exam_records WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!row?.paper_object?.endsWith('.pdf')) return null;
  const buf = await loadMock(userId, row.paper_object);
  if (!buf) return null;
  const bytes = new Uint8Array(buf);
  const entry = { at: Date.now(), bytes, sets: await locateQuestions(bytes).catch(() => []), type: row.key_type || '홀수', elective: row.key_elective ?? 0 };
  paperCache.set(id, entry);
  while (paperCache.size > 4) paperCache.delete(paperCache.keys().next().value ?? '');
  return entry;
}
/** One wrong question, cut from its paper, as a small PDF the app draws. */
router.get('/:id/question/:q', async (req, res) => {
  const q = Number(req.params.q);
  if (!Number.isInteger(q) || q < 1 || q > 100) throw badRequest('문항 번호가 이상해요.');
  const paper = await paperFor(req.session.userId, req.params.id);
  if (!paper) throw notFound('시험지 파일이 없어요.');
  const regions = regionFor(paper.sets, q, paper.type, paper.elective);
  if (!regions) throw notFound('시험지에서 이 문항을 찾지 못했어요.');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.send(await questionPdf(paper.bytes, regions));
});
/** @type {Map<string, { userId: string, ids: string[], subjects: string[], grades: number[], exp: number }>} */
const notes = new Map();
router.post('/wrong-note', async (req, res) => {
  const b = parse(z.object({ ids: z.array(z.string().uuid()).max(500).default([]), subjects: z.array(zText(40)).max(40).default([]), grades: z.array(zInt(1, 3)).max(3).default([]) }), req.body);
  const items = (await wrongItems(req.session.userId)).filter((w) => w.hasPaper && (!b.ids.length || b.ids.includes(w.id)) && (!b.subjects.length || b.subjects.includes(w.subject)) && (!b.grades.length || b.grades.includes(w.grade)));
  if (!items.length) throw badRequest('뽑을 오답이 없어요. 채점한 시험 중 시험지 파일이 있는 것만 모을 수 있어요.');
  const token = crypto.randomBytes(18).toString('base64url');
  const exp = Date.now() + 15 * 60_000;
  for (const [k, v] of notes) if (v.exp < Date.now()) notes.delete(k);
  notes.set(token, { userId: req.session.userId, ...b, exp });
  res.json({ url: `/api/mock-files/note/${token}`, count: items.length });
});
/** Where each wrong question goes on the subject's own OMR card. 수학 keeps 단답형 in the 단답형 boxes. */
function omrSlots(/** @type {string} */ subject) {
  const range = (/** @type {number} */ a, /** @type {number} */ b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  if (subject === '수학') return { obj: [...range(1, 15), ...range(23, 28)], short: [...range(16, 22), 29, 30] };
  return { obj: range(1, ['국어', '영어'].includes(subject) ? 45 : 20), short: /** @type {number[]} */ ([]) };
}
const isShortQ = (/** @type {string} */ subject, /** @type {number} */ q) => subject === '수학' && ((q >= 16 && q <= 22) || q >= 29);
/** Turn the chosen wrong questions into 오답 노트 exams (one per 과목, split when the card is full): paper + key + OMR + QR like any exam. */
router.post('/wrong-note/exam', async (req, res) => {
  const userId = req.session.userId;
  const b = parse(z.object({ subjects: z.array(zText(40)).max(40).default([]), grades: z.array(zInt(1, 3)).max(3).default([]) }), req.body);
  const all = (await wrongItems(userId)).filter((w) => w.hasPaper && !w.title.startsWith('오답 노트') && (!b.subjects.length || b.subjects.includes(w.subject)) && (!b.grades.length || b.grades.includes(w.grade)));
  if (!all.length) throw badRequest('만들 오답이 없어요.');
  const owner = (await one('SELECT display_name FROM users WHERE id=$1', [userId]))?.display_name ?? '';
  const today = new Date(Date.now() + 9 * 3600_000);
  const stamp = `${today.getUTCMonth() + 1}.${today.getUTCDate()}`;
  /** @type {string[]} */ const made = [];
  for (const subject of [...new Set(all.map((w) => w.subject))]) {
    const list = all.filter((w) => w.subject === subject);
    /** @type {{ w: typeof list[number], slot: number }[][]} */ const chunks = [];
    let cur = /** @type {{ w: typeof list[number], slot: number }[]} */ ([]), free = omrSlots(subject);
    for (const w of list) {
      const short = isShortQ(w.subject, w.q) || w.answer > 5;
      let pool = short ? free.short : free.obj;
      if (!pool.length) { chunks.push(cur); cur = []; free = omrSlots(subject); pool = short ? free.short : free.obj; }
      if (!pool.length) continue;
      cur.push({ w, slot: /** @type {number} */ (pool.shift()) });
    }
    if (cur.length) chunks.push(cur);
    for (const [ci, chunk] of chunks.entries()) {
      chunk.sort((a, b2) => a.slot - b2.slot);
      const items = [];
      for (const { w, slot } of chunk) {
        const paper = await paperFor(userId, w.id);
        const regions = paper ? regionFor(paper.sets, w.q, paper.type, paper.elective) : null;
        if (!paper || !regions) continue;
        items.push({ source: w.title.replace(` ${w.subject}`, ''), q: w.q, answer: w.answer, mine: w.mine, subject, group: subject, paper: paper.bytes, regions, slot });
      }
      if (!items.length) continue;
      const key = Array.from({ length: Math.max(...items.map((i) => i.slot)) }, () => 0);
      for (const it of items) key[it.slot - 1] = it.answer;
      const id = uuid();
      const title = `오답 노트 ${stamp}${chunks.length > 1 ? ` (${ci + 1})` : ''} ${subject}`;
      const pdf = await buildWrongNote(items, owner, false);
      const paperObject = await saveMock(userId, `mock/${userId}/${id}-paper.pdf`, `${title}.pdf`, pdf, 'application/pdf');
      const grade = Math.max(...chunk.map((c) => c.w.grade));
      await exec(
        `INSERT INTO mock_exam_records(id,user_id,title,subject,grade,exam_year,exam_month,source_url,paper_object,answer_key,updated_at) VALUES($1,$2,$3,$4,$5,$6,0,'note:',$7,$8::jsonb,now())`,
        [id, userId, title, subject, grade, today.getUTCFullYear(), paperObject, JSON.stringify(key)],
      );
      made.push(id);
    }
  }
  res.status(201).json({ made: made.length, ids: made });
});
/** The 오답 노트 PDF for a short-lived token (public, like the print link). */
async function serveNote(/** @type {string} */ token, /** @type {import('express').Response} */ res) {
  const spec = notes.get(token);
  if (!spec || spec.exp < Date.now()) return void res.status(403).send('링크가 만료됐어요. 다시 만들어 주세요.');
  const all = (await wrongItems(spec.userId)).filter((w) => w.hasPaper && (!spec.ids.length || spec.ids.includes(w.id)) && (!spec.subjects.length || spec.subjects.includes(w.subject)) && (!spec.grades.length || spec.grades.includes(w.grade)));
  const owner = (await one('SELECT display_name FROM users WHERE id=$1', [spec.userId]))?.display_name ?? '';
  /** @type {Map<string, { bytes: Uint8Array, sets: any, type: string, elective: number } | null>} */ const papers = new Map();
  const items = [];
  for (const w of all) {
    if (!papers.has(w.id)) {
      const row = await one('SELECT paper_object, key_type, key_elective FROM mock_exam_records WHERE id=$1', [w.id]);
      if (!row) continue;
      const buf = row.paper_object ? await loadMock(spec.userId, row.paper_object).catch(() => null) : null;
      const bytes = buf ? new Uint8Array(buf) : null;
      papers.set(w.id, bytes ? { bytes, sets: await locateQuestions(bytes).catch(() => []), type: row.key_type || '홀수', elective: row.key_elective ?? 0 } : null);
    }
    const paper = papers.get(w.id);
    if (!paper) continue;
    const regions = regionFor(paper.sets, w.q, paper.type, paper.elective);
    if (!regions) continue;
    const source = w.title.replace(` ${w.subject}`, '');
    items.push({ source, q: w.q, answer: w.answer, mine: w.mine, subject: w.subject, group: w.subject, paper: paper.bytes, regions });
  }
  if (!items.length) return void res.status(404).send('시험지에서 문항을 찾지 못했어요.');
  const pdf = await buildWrongNote(items, owner);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent('오답 노트.pdf')}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(pdf);
}
router.delete('/', async (req, res) => {
  const rows = await many('SELECT paper_object, key_object, omr_object FROM mock_exam_records WHERE user_id=$1', [req.session.userId]);
  const userId = req.session.userId;
  await exec('DELETE FROM mock_exam_records WHERE user_id=$1', [userId]);
  res.json({ ok: true, removed: rows.length });
  // Files go to the Drive trash afterwards, so the answer is quick.
  void (async () => { for (const r of rows) for (const o of [r.paper_object, r.key_object, r.omr_object]) await dropMock(userId, o); })();
});
router.delete('/:id', async (req, res) => {
  const old = await one('SELECT paper_object, key_object, omr_object FROM mock_exam_records WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]);
  if (old) for (const o of [old.paper_object, old.key_object, old.omr_object]) await dropMock(req.session.userId, o);
  if (!(await exec('DELETE FROM mock_exam_records WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('모의고사를 찾을 수 없어요.');
  res.json({ ok: true });
});
export default router;
