// @ts-check
import { Router } from 'express';
import { emit, subscribe } from '../lib/live.js';
import { many, one } from '../db/pool.js';
import { uuid } from '../lib/crypto.js';
import { badRequest } from '../lib/errors.js';

const router = Router();

// Events are account-scoped and short-lived; clients poll from their last seen cursor.
router.get('/', async (req, res) => {
  if (req.query.after === undefined) {
    // Read the bootstrap events and cursor from one MVCC snapshot. This avoids
    // skipping an event inserted between two separate initial queries.
    const initial = await one(
      `WITH latest AS (
         SELECT COALESCE(max(id),0)::bigint AS cursor
           FROM animation_events WHERE user_id=$1
       ), recent AS (
         SELECT id, event_key, title, kind, created_at
           FROM animation_events
          WHERE user_id=$1 AND created_at >= now() - interval '12 seconds'
          ORDER BY id ASC LIMIT 50
       )
       SELECT latest.cursor,
              COALESCE((SELECT json_agg(recent ORDER BY recent.id) FROM recent), '[]'::json) AS events
         FROM latest`,
      [req.session.userId],
    );
    return res.json({ events: initial?.events ?? [], cursor: Number(initial?.cursor ?? 0) });
  }
  const after = Math.max(0, Number(req.query.after) || 0);
  const rows = await many(
    `SELECT id, event_key, title, kind, created_at
       FROM animation_events
      WHERE user_id=$1 AND id>$2
      ORDER BY id ASC LIMIT 50`,
    [req.session.userId, after],
  );
  res.json({ events: rows, cursor: rows.length ? Number(rows[rows.length - 1].id) : after });
});

router.get('/stream', (req, res) => { subscribe(req.session.userId, req, res); });

router.post('/', async (req, res) => {
  const kind = req.body?.kind;
  const title = String(req.body?.title ?? '').trim().slice(0, 200);
  if (!['start','done','homework','submit','assign'].includes(kind)) throw badRequest('가방 정리 애니메이션은 다른 기기로 전송하지 않아요.');
  const eventKey = String(req.body?.event_key ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(eventKey)) throw badRequest('이벤트 식별자가 올바르지 않아요.');
  const row = await one(
    `INSERT INTO animation_events(event_key,user_id,title,kind)
     VALUES($1,$2,$3,$4)
     ON CONFLICT(event_key) DO NOTHING
     RETURNING id,event_key,title,kind,created_at`,
    [eventKey, req.session.userId, title, kind],
  );
  if (row) {
    await emit(req.session.userId, { type: 'animation', event: row });
    // Keep only a short recent window; this is an animation signal, not an activity archive.
    await many('DELETE FROM animation_events WHERE user_id=$1 AND id < $2', [req.session.userId, Math.max(0, Number(row.id)-300)]);
  }
  res.status(row ? 201 : 200).json(row ?? { duplicate: true });
});

export default router;
