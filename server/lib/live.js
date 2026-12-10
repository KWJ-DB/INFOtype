import { one } from '../db/pool.js';

/** @type {Map<string, Set<import('express').Response>>} */
const clients = new Map();

/** Keep a server-sent-events stream open for this user until the client goes away. */
export function subscribe(/** @type {string} */ userId, /** @type {import('express').Request} */ req, /** @type {import('express').Response} */ res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write('retry: 2000\\n\\n');
  let set = clients.get(userId);
  if (!set) clients.set(userId, (set = new Set()));
  set.add(res);
  const beat = setInterval(() => res.write(': ping\\n\\n'), 20_000);
  const end = () => { clearInterval(beat); set?.delete(res); if (set && !set.size) clients.delete(userId); };
  req.on('close', end);
  res.on('error', end);
}

/** A durable sequence is shared by all Worker isolates and all signed-in devices. */
export async function liveSequence(/** @type {string} */ userId) {
  const row = await one('SELECT sequence FROM public.user_live_state WHERE user_id=$1', [userId]);
  return Number(row?.sequence ?? 0);
}

/**
 * Advance the per-user cursor in Postgres before broadcasting locally.
 * The database cursor is the cross-isolate fallback; the local SSE fan-out is
 * still used for connected clients handled by the same warm isolate.
 */
export async function emit(/** @type {string} */ userId, /** @type {Record<string, unknown>} */ data) {
  let sequence = Date.now();
  try {
    const row = await one(
      `INSERT INTO public.user_live_state(user_id, sequence, changed_at)
       VALUES($1, 1, now())
       ON CONFLICT (user_id) DO UPDATE
       SET sequence = user_live_state.sequence + 1, changed_at = now()
       RETURNING sequence`,
      [userId],
    );
    if (row?.sequence != null) sequence = Number(row.sequence);
  } catch (error) {
    // Keep the in-isolate broadcast working if the durable cursor is temporarily unavailable.
    console.error('[INFOtype live cursor]', error instanceof Error ? error.message : String(error));
  }
  const set = clients.get(userId);
  if (!set) return sequence;
  const line = `data: ${JSON.stringify({ ...data, sequence })}\\n\\n`;
  for (const r of set) { try { r.write(line); } catch { /* closed */ } }
  return sequence;
}
