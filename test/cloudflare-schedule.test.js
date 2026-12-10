import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudflareJobNames } from '../server/lib/cloudflare-schedule.js';

const utc = (value) => Date.parse(value);

test('runs morning supplies reminder at 07:00 Korea time', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-10T22:00:00Z')), [
    'daily-kakao', 'kiosk-away-watch', 'greenlamp-sync', 'supplies-reminder',
    'academy-leave', 'study-watch', 'duel',
  ]);
});

test('runs daily maintenance at 00:05 Korea time', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-10T15:05:00Z')), [
    'daily-kakao', 'kiosk-away-watch', 'greenlamp-sync', 'daily-maintenance',
    'study-watch', 'duel',
  ]);
});

test('runs the weekly parent report on Monday at 08:20 Korea time', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-13T23:20:00Z')), [
    'daily-kakao', 'kiosk-away-watch', 'greenlamp-sync', 'academy-leave',
    'weekly-report', 'study-watch', 'duel',
  ]);
});

test('does not run the Green Lamp sync between half-hour intervals overnight', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-10T17:15:00Z')), [
    'daily-kakao', 'kiosk-away-watch', 'duel',
  ]);
});


test('dispatches the five-minute task monitor separately', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-10T22:05:00Z'), '*/5 * * * *'), ['task-watch']);
});

test('dispatches the ten-minute duty-link sync separately', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-10T22:10:00Z'), '*/10 * * * *'), ['duty-links']);
});
