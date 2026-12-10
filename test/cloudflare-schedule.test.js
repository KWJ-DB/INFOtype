import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudflareJobNames } from '../server/lib/cloudflare-schedule.js';

const utc = (value) => Date.parse(value);

test('runs morning supplies reminder at 07:00 Korea time', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-10T22:00:00Z')), [
    'daily-kakao', 'kiosk-away-watch', 'greenlamp-sync', 'task-watch', 'supplies-reminder',
    'academy-leave', 'study-watch', 'duel', 'duty-links',
  ]);
});

test('runs daily maintenance at 00:05 Korea time', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-10T15:05:00Z')), [
    'daily-kakao', 'kiosk-away-watch', 'greenlamp-sync', 'task-watch', 'daily-maintenance',
    'study-watch', 'duel',
  ]);
});

test('runs the weekly parent report on Monday at 08:20 Korea time', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-13T23:20:00Z')), [
    'daily-kakao', 'kiosk-away-watch', 'greenlamp-sync', 'task-watch', 'academy-leave',
    'weekly-report', 'study-watch', 'duel', 'duty-links',
  ]);
});

test('does not run the Green Lamp sync between half-hour intervals overnight', () => {
  assert.deepEqual(cloudflareJobNames(utc('2026-12-10T17:15:00Z')), [
    'daily-kakao', 'kiosk-away-watch', 'task-watch', 'duel',
  ]);
});
