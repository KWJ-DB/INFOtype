// @ts-check
import { Router } from 'express';
import { buildSet, exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { parse, z, zDateOrNull, zText } from '../lib/validate.js';
import { config } from '../config.js';

const router = Router();

const lectureSchema = z.object({
  title: zText(200).default(''),
  url: z.string().trim().max(2000).regex(/^https?:\/\/\S+$/i, 'https://로 시작하는 링크를 넣어 주세요.'),
  academy: zText(80).default(''),
  subject: zText(80).default(''),
  lecture_date: zDateOrNull.default(null),
  note: zText(20_000).default(''),
  watched: z.boolean().default(false),
});

/** Viewing saved lecture links requires a signed-in session; extra passkey checks are for protected changes. */
router.get('/', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await many('SELECT * FROM lectures WHERE user_id=$1 ORDER BY lecture_date DESC NULLS LAST, created_at DESC', [req.session.userId]));
});

/** The video's own title from YouTube, so a pasted link gets a name. Empty when it cannot be found. */
async function youtubeTitle(/** @type {string} */ url) {
  if (!/^https:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i.test(url)) return '';
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, { signal: AbortSignal.timeout(4000) });
    if (!r.ok) return '';
    const d = /** @type {{ title?: string }} */ (await r.json());
    return String(d.title ?? '').slice(0, 200);
  } catch {
    return '';
  }
}

router.post('/', async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : [req.body];
  if (items.length > 200) throw badRequest('한 번에 200개까지 넣을 수 있어요.');
  const rows = [];
  for (const raw of items) {
    const b = parse(lectureSchema, raw);
    if (!b.title) b.title = (await youtubeTitle(b.url)) || '';
    rows.push(await one(
      `INSERT INTO lectures(id,user_id,title,url,academy,subject,lecture_date,note,watched) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [uuid(), req.session.userId, b.title, b.url, b.academy, b.subject, b.lecture_date, b.note, b.watched],
    ));
  }
  res.status(201).json(Array.isArray(req.body?.items) ? rows : rows[0]);
});

/** Public YouTube metadata for a saved lecture. The API key stays on the server. */
router.get('/metadata/:videoId', async (req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=3600');
  const videoId = String(req.params.videoId || '');
  if (!/^[\\w-]{6,20}$/.test(videoId)) throw badRequest('유튜브 영상 주소를 확인해 주세요.');
  if (!config.youtubeApiKey) return res.json({ available: false, title: '', description: '', chapters: [] });
  const endpoint = new URL('https://www.googleapis.com/youtube/v3/videos');
  endpoint.searchParams.set('part', 'snippet');
  endpoint.searchParams.set('id', videoId);
  endpoint.searchParams.set('key', config.youtubeApiKey);
  try {
    const response = await fetch(endpoint, { signal: AbortSignal.timeout(7000) });
    if (!response.ok) return res.status(502).json({ error: '유튜브 설명을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.' });
    const payload = /** @type {{ items?: { snippet?: { title?: string; description?: string } }[] }} */ (await response.json());
    const snippet = payload.items?.[0]?.snippet;
    if (!snippet) return res.json({ available: true, title: '', description: '', chapters: [] });
    const description = String(snippet.description || '').slice(0, 10000);
    const chapters = [];
    for (const line of description.split(/\\r?\\n/)) {
      const match = line.trim().match(/^(?:(\\d{1,2}):)?(\\d{1,2}):(\\d{2})\\s+(.+)$/);
      if (!match) continue;
      const seconds = Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
      const title = match[4].trim().slice(0, 160);
      if (title && (!chapters.length || seconds > chapters[chapters.length - 1].start)) chapters.push({ start: seconds, title });
    }
    return res.json({ available: true, title: String(snippet.title || '').slice(0, 200), description, chapters: chapters.slice(0, 100) });
  } catch {
    return res.status(502).json({ error: '유튜브 정보를 연결하지 못했어요. 잠시 후 다시 시도해 주세요.' });
  }
});

router.patch('/:id', async (req, res) => {
  const patch = parse(lectureSchema.partial(), req.body);
  const { sql, values, count } = buildSet(patch, 3);
  if (!count) throw badRequest('바꿀 내용이 없어요.');
  const row = await one(`UPDATE lectures SET ${sql}, updated_at=now() WHERE id=$1 AND user_id=$2 RETURNING *`, [req.params.id, req.session.userId, ...values]);
  if (!row) throw notFound('강의를 찾을 수 없어요.');
  res.json(row);
});

router.delete('/:id', async (req, res) => {
  if (!(await exec('DELETE FROM lectures WHERE id=$1 AND user_id=$2', [req.params.id, req.session.userId]))) throw notFound('강의를 찾을 수 없어요.');
  res.json({ ok: true });
});

export default router;
