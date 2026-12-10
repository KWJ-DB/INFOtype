import { markLiveEmission, one } from '../db/pool.js';
import { config } from '../config.js';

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
  res.write('retry: 2000\n\n');
  let set = clients.get(userId);
  if (!set) clients.set(userId, (set = new Set()));
  set.add(res);
  const beat = setInterval(() => res.write(': ping\n\n'), 20_000);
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
 * Worker replacement for the isolate-local seat bus. The caller holds a request
 * for a bounded interval and reads the same per-user cursor across all isolates.
 * @param {string} userId
 * @param {number} since
 * @param {number} timeoutMs
 */
export async function waitLiveSequence(userId, since, timeoutMs = 5_000) {
  let current = await liveSequence(userId);
  if (!since || current !== since) return current;
  await new Promise((resolve) => setTimeout(resolve, timeoutMs));
  current = await liveSequence(userId);
  return current;
}

/** Advance the per-user cursor before a successful write is processed. */
export async function bumpLiveSequence(/** @type {string} */ userId) {
  const row = await one(
    `INSERT INTO public.user_live_state(user_id, sequence, changed_at)
     VALUES($1, 1, now())
     ON CONFLICT (user_id) DO UPDATE
     SET sequence = user_live_state.sequence + 1, changed_at = now()
     RETURNING sequence`,
    [userId],
  );
  return Number(row?.sequence ?? 0);
}

/** Notify clients connected to this isolate (durable cross-isolate checks use liveSequence). */
export function broadcastLive(/** @type {string} */ userId, /** @type {Record<string, unknown>} */ data) {
  const set = clients.get(userId);
  if (!set) return;
  const line = `data: ${JSON.stringify(data)}\n\n`;
  for (const r of set) { try { r.write(line); } catch { /* closed */ } }
}

/** Advance the shared cursor and fan out the same event to local SSE clients. */
export async function emit(/** @type {string} */ userId, /** @type {Record<string, unknown>} */ data) {
  // The Node server already broadcasts local SSE changes in-process. The durable
  // cursor is only needed when Worker isolates do not share memory.
  if (!config.isWorker) {
    broadcastLive(userId, data);
    return 0;
  }
  let sequence = Date.now();
  try {
    sequence = await bumpLiveSequence(userId);
    markLiveEmission();
  } catch (error) {
    console.error('[INFOtype live cursor]', error instanceof Error ? error.message : String(error));
  }
  broadcastLive(userId, { ...data, sequence });
  // LiveSync invalidates active queries on a generic change event. Keep that
  // contract even when a route also emits a domain-specific event type.
  if (data.type !== 'changed') broadcastLive(userId, { type: 'changed', sequence });
  return sequence;
}
