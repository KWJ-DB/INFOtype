import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('API log analyzer ranks routes by payload and request frequency', () => {
  const input = [
    JSON.stringify({ level: 30, method: 'GET', path: '/api/kiosk/where', status: 200, ms: 12, payloadBytes: 1000, contentEncoding: 'gzip', msg: 'http' }),
    JSON.stringify({ level: 30, method: 'GET', path: '/api/kiosk/where', status: 200, ms: 18, payloadBytes: 2000, contentEncoding: 'gzip', msg: 'http' }),
    JSON.stringify({ level: 30, method: 'GET', path: '/api/study/stats', status: 200, ms: 30, payloadBytes: 9000, contentEncoding: 'identity', msg: 'http' }),
    JSON.stringify({ level: 30, msg: 'unrelated log' }),
  ].join('\n') + '\n';
  const run = spawnSync(process.execPath, ['scripts/analyze-api-logs.mjs'], { input, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.requests, 3);
  assert.equal(result.uniqueRoutes, 2);
  assert.equal(result.measuredPayloadBytes, 12000);
  assert.equal(result.topByFrequency[0].path, '/api/kiosk/where');
  assert.equal(result.topByFrequency[0].requests, 2);
  assert.equal(result.topByPayload[0].path, '/api/study/stats');
  assert.equal(result.topByPayload[0].payloadMiB, 0.009);
});
