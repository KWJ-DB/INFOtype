// @ts-check
/**
 * 채팅: the student and the parents (by the parent link) send each other text and photos.
 * The other side hears it as a notification; an open chat asks for new ones every few seconds.
 */
import { Router } from 'express';
import { exec, many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest, notFound } from '../lib/errors.js';
import { notify } from '../lib/push.js';
import { getObject, putObject } from '../lib/storage.js';
import { getUser } from '../lib/accounts.js';
import { smallUpload } from '../middleware.js';

const COLS = `id, sender, body, (photo_path IS NOT NULL) AS photo, date_trunc('milliseconds', created_at) AS created_at, read_at`;
const PHOTO = /^image\/(jpeg|png|webp|heic|heif|gif)$/;

/** Messages after a time (or the last 200), oldest first; the other side's unread ones are marked read. */
export async function chatList(/** @type {string} */ userId, /** @type {'student' | 'parent'} */ me, /** @type {string | undefined} */ after) {
  const rows = after && !Number.isNaN(Date.parse(after))
    ? await many(`SELECT ${COLS} FROM chat_messages WHERE user_id=$1 AND date_trunc('milliseconds', created_at) > $2::timestamptz ORDER BY created_at LIMIT 200`, [userId, after])
    : (await many(`SELECT ${COLS} FROM chat_messages WHERE user_id=$1 ORDER BY created_at DESC LIMIT 200`, [userId])).reverse();
  await exec(`UPDATE chat_messages SET read_at=now() WHERE user_id=$1 AND sender<>$2 AND read_at IS NULL`, [userId, me]);
  return rows;
}

/** Keep one message (text, a photo, or both) and tell the other side. */
export async function chatSend(/** @type {string} */ userId, /** @type {'student' | 'parent'} */ me, /** @type {{ body?: string, file?: any, linkId?: string | null, name?: string }} */ m) {
  const body = String(m.body ?? '').trim().slice(0, 2000);
  const file = m.file;
  if (file && !PHOTO.test(String(file.mimetype))) throw badRequest('사진만 보낼 수 있어요.');
  if (!body && !file) throw badRequest('내용을 적어 주세요.');
  const id = uuid();
  let photo = null;
  if (file) {
    photo = `chat/${userId}/${id}`;
    await putObject(photo, file.buffer, file.mimetype);
  }
  const row = await one(`INSERT INTO chat_messages(id, user_id, sender, link_id, body, photo_path) VALUES($1,$2,$3,$4,$5,$6) RETURNING ${COLS}`, [id, userId, me, m.linkId ?? null, body, photo]);
  const text = body || '사진';
  if (me === 'parent') await notify(userId, 'student', { title: m.name || '엄마', body: text, tag: `chat-${id}`, url: '/chat' });
  else {
    const u = await getUser(userId);
    await notify(userId, 'parents', { title: String(u?.display_name || '학생'), body: text, tag: `chat-${id}` });
  }
  return row;
}

/** The photo of a message of this student. */
export async function chatPhoto(/** @type {string} */ userId, /** @type {string} */ id, /** @type {import('express').Response} */ res) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('사진을 찾을 수 없어요.');
  const row = await one('SELECT photo_path FROM chat_messages WHERE id=$1 AND user_id=$2', [id, userId]);
  if (!row?.photo_path) throw notFound('사진을 찾을 수 없어요.');
  const buf = await getObject(row.photo_path);
  if (!buf) throw notFound('사진을 찾을 수 없어요.');
  const head = buf.subarray(0, 12).toString('hex');
  res.setHeader('Content-Type', head.startsWith('89504e47') ? 'image/png' : head.startsWith('52494646') ? 'image/webp' : head.startsWith('47494638') ? 'image/gif' : 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
  res.send(buf);
}

/** The student's side (signed in). */
const router = Router();
router.get('/chat', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await chatList(req.session.userId, 'student', typeof req.query.after === 'string' ? req.query.after : undefined));
});
router.get('/chat/unread', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const r = await one(`SELECT count(*)::int AS n FROM chat_messages WHERE user_id=$1 AND sender='parent' AND read_at IS NULL`, [req.session.userId]);
  res.json({ n: r?.n ?? 0 });
});
router.get('/chat/photo/:id', async (req, res) => { await chatPhoto(req.session.userId, String(req.params.id), res); });
router.post('/chat', smallUpload.single('photo'), async (req, res) => {
  res.status(201).json(await chatSend(req.session.userId, 'student', { body: req.body?.body, file: req.file }));
});

export default router;
