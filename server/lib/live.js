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

export function emit(/** @type {string} */ userId, /** @type {Record<string, unknown>} */ data) {
  const set = clients.get(userId);
  if (!set) return;
  const line = `data: ${JSON.stringify(data)}\n\n`;
  for (const r of set) { try { r.write(line); } catch { /* closed */ } }
}
