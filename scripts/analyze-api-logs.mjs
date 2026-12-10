#!/usr/bin/env node
// Analyze newline-delimited Pino logs emitted by server/middleware.js requestLog.
// Usage: node scripts/analyze-api-logs.mjs < render-logs.jsonl
import readline from 'node:readline';

const routes = new Map();
let total = 0;
let malformed = 0;
const quantile = (values, q) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))];
};

for await (const line of readline.createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let row;
  try { row = JSON.parse(line); } catch { malformed++; continue; }
  // Pino's message is commonly in "msg"; tolerate a wrapped log record too.
  if (row.msg !== 'http' && row.message !== 'http' && row.event !== 'http') continue;
  if (!row.path || !row.method) continue;
  const key = `${row.method} ${row.path}`;
  const item = routes.get(key) ?? { method: row.method, path: row.path, count: 0, bytes: 0, statuses: {}, durations: [], compressed: 0 };
  item.count++;
  item.bytes += Number(row.payloadBytes) || 0;
  item.statuses[row.status] = (item.statuses[row.status] || 0) + 1;
  if (Number.isFinite(Number(row.ms))) item.durations.push(Number(row.ms));
  if (row.contentEncoding && row.contentEncoding !== 'identity') item.compressed++;
  routes.set(key, item);
  total++;
}

const sorted = [...routes.values()].sort((a, b) => b.bytes - a.bytes);
const bytes = sorted.reduce((sum, r) => sum + r.bytes, 0);
console.log(JSON.stringify({
  requests: total,
  uniqueRoutes: routes.size,
  malformedLines: malformed,
  measuredPayloadBytes: bytes,
  measuredPayloadMiB: Number((bytes / 1024 / 1024).toFixed(2)),
  note: 'payloadBytes is pre-compression application payload, not actual wire egress.',
  topByPayload: sorted.slice(0, 30).map(r => ({
    method: r.method, path: r.path, requests: r.count,
    payloadMiB: Number((r.bytes / 1024 / 1024).toFixed(3)),
    averagePayloadKiB: Number((r.bytes / r.count / 1024).toFixed(2)),
    p50Ms: quantile(r.durations, .50), p95Ms: quantile(r.durations, .95),
    compressedResponses: r.compressed, statuses: r.statuses,
  })),
  topByFrequency: [...sorted].sort((a, b) => b.count - a.count).slice(0, 30).map(r => ({
    method: r.method, path: r.path, requests: r.count,
    payloadMiB: Number((r.bytes / 1024 / 1024).toFixed(3)),
    averagePayloadKiB: Number((r.bytes / r.count / 1024).toFixed(2)),
    p50Ms: quantile(r.durations, .50), p95Ms: quantile(r.durations, .95),
  })),
}, null, 2));
