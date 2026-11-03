// @ts-check
import { Router } from 'express';
import { many } from '../db/pool.js';

const router = Router();

/** Quick search across the workspace for the command palette. */
router.get('/', async (req, res) => {
  const raw = String(req.query.q || '').trim().slice(0, 80);
  if (raw.length < 1) return res.json([]);
  const q = `%${raw.replace(/[%_\\]/g, '\\$&')}%`;
  const userId = req.session.userId;
  const [tasks, projects, assessments, memos, files, books] = await Promise.all([
    many(`SELECT id, title, due_date, completed FROM tasks WHERE user_id=$1 AND (title ILIKE $2 OR description ILIKE $2) ORDER BY completed, abs(due_date - (now() AT TIME ZONE 'Asia/Seoul')::date), due_date LIMIT 8`, [userId, q]),
    many(`SELECT id, title, status FROM projects WHERE user_id=$1 AND (title ILIKE $2 OR description ILIKE $2) LIMIT 6`, [userId, q]),
    many(`SELECT id, title, subject, deadline FROM assessments WHERE user_id=$1 AND (title ILIKE $2 OR subject ILIKE $2 OR description ILIKE $2) LIMIT 6`, [userId, q]),
    many(`SELECT id, title, left(body, 80) AS body FROM memos WHERE user_id=$1 AND (title ILIKE $2 OR body ILIKE $2) ORDER BY updated_at DESC LIMIT 6`, [userId, q]),
    many(`SELECT id, original_name, project_id FROM files WHERE user_id=$1 AND original_name ILIKE $2 ORDER BY created_at DESC LIMIT 6`, [userId, q]),
    many(`SELECT id, title, class_label FROM gradebooks WHERE user_id=$1 AND (title ILIKE $2 OR subject ILIKE $2 OR class_label ILIKE $2) LIMIT 4`, [userId, q]),
  ]);
  res.json([
    ...tasks.map((t) => ({ type: 'task', id: t.id, title: t.title, sub: t.due_date, done: t.completed })),
    ...projects.map((p) => ({ type: 'project', id: p.id, title: p.title, sub: p.status })),
    ...assessments.map((a) => ({ type: 'assessment', id: a.id, title: a.title, sub: [a.subject, a.deadline].filter(Boolean).join(' · ') })),
    ...memos.map((m) => ({ type: 'memo', id: m.id, title: m.title || m.body || '그림 메모', sub: m.title ? m.body : '' })),
    ...files.map((f) => ({ type: 'file', id: f.id, title: f.original_name, sub: '' })),
    ...books.map((b) => ({ type: 'gradebook', id: b.id, title: b.title, sub: b.class_label })),
  ]);
});

export default router;
