import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { Client, pool, resetDatabase, startServer } from './helpers.js';
import { applyDuty } from '../server/lib/greenlamp.js';
let server, base;
before(async () => { await resetDatabase(); ({ server, base } = await startServer()); });
after(async () => { server.close(); await pool.end(); });
test('시간표 link saved; a duty table applied', async () => {
  const c = new Client(base); const id = await c.login();
  const times = [['08:30', '08:59'], ['09:00', '09:50']];
  const r = await c.patch('/api/settings', { managed: { on: true, times, days: {}, dutyUrl: 'https://link.millionz.kr/1dn8Cen' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.settings.managed.dutyUrl, 'https://link.millionz.kr/1dn8Cen');
  assert.equal((await c.patch('/api/settings', { managed: { on: true, times, days: {}, dutyUrl: 'https://evil.example/x' } })).status, 400);
  assert.equal(await applyDuty(id, { times, duty: { 1: [2] } }), true);
  assert.equal(await applyDuty(id, { times, duty: { 1: [2] } }), false);
  const s = (await c.get('/api/me')).data;
  assert.deepEqual(s.settings.managed.duty, { 1: [2] });
});
