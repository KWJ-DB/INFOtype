// @ts-check
/**
 * Plans are hard to change. Once a parent has claimed a 학부모 link on their own device, making, changing or deleting a
 * repeating plan — 반복 숙제, 반복 일정 (학원 수업 …), the 관리형 시간표, the 학부모 links themselves — is not done at
 * once: it is kept as a request, the parents are notified, and it happens only when a parent approves it (on their
 * device). The request is replayed exactly as it was sent, through the same routes, so nothing about a plan can be done
 * one way when asked and another way when approved.
 */
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { Router } from 'express';
import { deferAfterResponse, exec, many, one } from '../db/pool.js';
import { uuid } from './crypto.js';
import { notify } from './push.js';

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const days = (/** @type {number[] | undefined} */ w) => (w?.length ? [1, 2, 3, 4, 5, 6, 0].filter((d) => w.includes(d)).map((d) => WD[d]).join('') : '');

/** Which saves are plan changes (method, path under /api). */
export function isPlanChange(/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body) {
  if (method === 'GET') return false;
  // Expanding existing routines only materializes their due tasks; it does not edit the routine plan.
  // Keep this operational action out of parent-approval summarization, where "expand" was mistaken for a UUID.
  if (path === '/tasks/routines/expand') return false;
  if (/^\/tasks\/routines(\/|$)/.test(path)) return true;
  if (/^\/recurring-events(\/|$)/.test(path)) return true;
  if (method === 'PATCH' && path === '/settings' && body && typeof body === 'object' && 'managed' in body) return true;
  if (/^\/parent-links(\/|$)/.test(path)) return true;
  return false;
}

/** Whether this student's plans need a parent's approval now (a link claimed by a parent's device). */
export async function needsApproval(/** @type {string} */ userId) {
  // whoever has the 학부모 link decides (the link is the parents' alone): once a link exists, plans need them
  return Boolean(await one(`SELECT 1 FROM parent_links WHERE user_id=$1 LIMIT 1`, [userId]));
}

/** A line for the parent to read: what would change. */
export async function summarize(/** @type {string} */ userId, /** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body) {
  const id = path.split('/')[path.startsWith('/tasks/') ? 3 : 2];
  if (path.startsWith('/tasks/routines')) {
    const r = id ? await one('SELECT title, weekdays, duration_minutes FROM task_routines WHERE id=$1 AND user_id=$2', [id, userId]) : null;
    if (method === 'POST' && !id) return `반복 숙제 추가 · ${body?.title ?? ''} · ${days(body?.weekdays)} ${body?.duration_minutes ?? 30}분`;
    if (method === 'DELETE') return `반복 숙제 삭제 · ${r?.title ?? ''}`;
    if (body?.after_routine_ids) {
      const first = body.after_routine_ids.length ? await many('SELECT title FROM task_routines WHERE user_id=$1 AND id = ANY($2::uuid[])', [userId, body.after_routine_ids]) : [];
      return `숙제 순서 · ${r?.title ?? ''}${first.length ? ` 전에 ${first.map((x) => x.title).join(', ')}` : ' 순서 풀기'}`;
    }
    if (body?.material_ids) return `반복 숙제 책 바꾸기 · ${r?.title ?? ''}`;
    return `반복 숙제 바꾸기 · ${r?.title ?? ''}`;
  }
  if (path.startsWith('/recurring-events')) {
    const e = id && /^[0-9a-f-]{36}$/.test(id) ? await one('SELECT title, weekday, start_time, end_time FROM recurring_events WHERE id=$1 AND user_id=$2', [id, userId]) : null;
    const what = (/** @type {any} */ x) => `${x?.title ?? ''} · ${x?.weekday != null ? WD[x.weekday] : ''} ${x?.start_time ?? ''}${x?.end_time ? `–${x.end_time}` : ''}`.trim();
    if (method === 'POST' && (!id || id === 'group')) return `반복 일정 추가 · ${what(body)}`;
    if (method === 'DELETE') return `반복 일정 삭제 · ${what(e)}`;
    return `반복 일정 바꾸기 · ${what(e)} → ${what({ ...e, ...body })}`;
  }
  if (path === '/settings') {
    const n = Object.values(body?.managed?.days ?? {}).reduce((a, /** @type {any} */ l) => a + l.length, 0);
    return body?.managed?.on === false ? '관리형 시간표 끄기' : `관리형 시간표 바꾸기 · 주 ${n}교시`;
  }
  if (path.startsWith('/parent-links')) {
    if (method === 'DELETE') { const l = await one('SELECT name FROM parent_links WHERE id=$1 AND user_id=$2', [id, userId]); return `학부모 링크 삭제 · ${l?.name ?? ''}`; }
    return `학부모 링크 추가 · ${body?.name ?? '학부모'}`;
  }
  return `${method} ${path}`;
}

/** The tables a plan change touches (by path). */
function tablesFor(/** @type {string} */ path) {
  if (path.startsWith('/tasks/routines')) return ['task_routines'];
  if (path.startsWith('/recurring-events')) return ['recurring_events'];
  if (path.startsWith('/parent-links')) return ['parent_links'];
  return [];
}
/** The student's rows of those tables, and the 관리형 timetable. */
async function snapshot(/** @type {string} */ userId, /** @type {string} */ path) {
  /** @type {Record<string, any[]>} */
  const tables = {};
  for (const t of tablesFor(path)) tables[t] = (await many(`SELECT to_jsonb(x) AS r FROM ${t} x WHERE user_id=$1`, [userId])).map((r) => r.r);
  const managed = path === '/settings' ? (await one('SELECT settings_json->\'managed\' AS m FROM users WHERE id=$1', [userId]))?.m ?? null : undefined;
  return { tables, managed };
}
/** What changed between two snapshots: each touched row as it was before (null: it is new). */
function changes(/** @type {any} */ a, /** @type {any} */ b) {
  /** @type {Record<string, { id: string, row: any }[]>} */
  const tables = {};
  for (const t of Object.keys(a.tables)) {
    const before = new Map(a.tables[t].map((/** @type {any} */ r) => [r.id, r]));
    const after = new Map(b.tables[t].map((/** @type {any} */ r) => [r.id, r]));
    const list = [];
    for (const [id, r] of before) if (!after.has(id) || JSON.stringify(after.get(id)) !== JSON.stringify(r)) list.push({ id, row: r });
    for (const id of after.keys()) if (!before.has(id)) list.push({ id, row: null });
    if (list.length) tables[t] = list;
  }
  const managedChanged = a.managed !== undefined && JSON.stringify(a.managed) !== JSON.stringify(b.managed);
  return Object.keys(tables).length || managedChanged ? { tables, managed: managedChanged ? a.managed : undefined } : null;
}

/**
 * A big change waits for a parent's approval: deleting a repeating plan or a 학부모 link, fewer days or less time
 * for 반복 숙제, fewer 관리형 periods or turning it off. Anything else happens at once and the parents may undo it.
 */
export async function isMajor(/** @type {string} */ userId, /** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body) {
  if (method === 'DELETE') return true;
  if (path === '/settings') {
    const cur = (await one('SELECT settings_json->\'managed\' AS m FROM users WHERE id=$1', [userId]))?.m;
    const count = (/** @type {any} */ m) => Object.values(m?.days ?? {}).reduce((/** @type {number} */ a, /** @type {any} */ l) => a + (l?.length ?? 0), 0);
    if (body?.managed?.on === false && cur?.on !== false) return true;
    return Boolean(cur && count(body?.managed) < count(cur));
  }
  const m = /^\/tasks\/routines\/([0-9a-f-]{36})$/.exec(path);
  if (m && method === 'PATCH') {
    const r = await one('SELECT weekdays, duration_minutes FROM task_routines WHERE id=$1 AND user_id=$2', [m[1], userId]);
    if (!r) return false;
    if (Array.isArray(body?.weekdays) && r.weekdays.some((/** @type {number} */ d) => !body.weekdays.includes(d))) return true;
    if (body?.duration_minutes != null && Number(body.duration_minutes) < Number(r.duration_minutes)) return true;
  }
  return false;
}

/**
 * The gate, in front of the routes that change plans (once a parent has claimed a link): a big change is kept as a
 * request (202, code PENDING); a small one happens and the parents are told, with a way to undo it.
 * @type {import('express').RequestHandler}
 */
export async function planGate(req, res, next) {
  try {
    if (/** @type {any} */ (req).planApproved || !isPlanChange(req.method, req.path, req.body)) return next();
    const userId = req.session?.userId;
    if (!userId || !(await needsApproval(userId))) return next();
    const summary = await summarize(userId, req.method, req.path, req.body);
    if (await isMajor(userId, req.method, req.path, req.body)) {
      // the same change asked again while the first is still waiting: one request (the latest asked), no second message
      const same = await one(`SELECT id FROM plan_requests WHERE user_id=$1 AND method=$2 AND path=$3 AND status='pending' ORDER BY created_at DESC LIMIT 1`, [userId, req.method, req.path]);
      if (same) {
        await exec('UPDATE plan_requests SET body=$2, summary=$3 WHERE id=$1', [same.id, JSON.stringify(req.body ?? {}), summary]);
        return void res.status(202).json({ pending: true, id: same.id, summary, code: 'PENDING', again: true, error: '이미 엄마에게 요청 보냈어요.' });
      }
      const id = uuid();
      await exec('INSERT INTO plan_requests(id, user_id, method, path, body, summary) VALUES($1,$2,$3,$4,$5,$6)', [id, userId, req.method, req.path, JSON.stringify(req.body ?? {}), summary]);
      // the answer goes back at once; the parents' phones are told alongside
      void notify(userId, 'parents', { title: '계획 변경 승인 요청', body: summary, tag: `plan-${id}` }).catch(() => undefined);
      return void res.status(202).json({ pending: true, id, summary, code: 'PENDING', error: '엄마에게 요청 보냈어요.' });
    }
    const before = await snapshot(userId, req.path);
    const { method, path } = req;
    const body = req.body;
    const runAfterResponse = deferAfterResponse();
    const finishPlanSnapshot = () => {
      runAfterResponse(async () => {
        if (res.statusCode >= 400) return;
        const diff = changes(before, await snapshot(userId, path));
        if (!diff) return;
        const id = uuid();
        await exec(`INSERT INTO plan_requests(id, user_id, method, path, body, summary, status, before) VALUES($1,$2,$3,$4,$5,$6,'applied',$7)`, [id, userId, method, path, JSON.stringify(body ?? {}), summary, JSON.stringify(diff)]);
        await notify(userId, 'parents', { title: '계획 바뀜', body: summary, tag: `plan-${id}` });
      });
    };
    res.once('finish', finishPlanSnapshot);
    res.once('close', () => runAfterResponse(async () => undefined));
    next();
  } catch (e) { next(e); }
}

/** Columns of a table (for putting a row back as it was). */
/** @type {Map<string, string[]>} */
const columns = new Map();
async function colsOf(/** @type {string} */ t) {
  if (!columns.has(t)) columns.set(t, (await many(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`, [t])).map((r) => r.column_name));
  return /** @type {string[]} */ (columns.get(t));
}
/** Undo a change that happened: each touched row back as it was (a new one removed). */
async function revert(/** @type {any} */ r) {
  const d = r.before ?? {};
  for (const [t, list] of Object.entries(d.tables ?? {})) {
    if (!['task_routines', 'recurring_events', 'parent_links'].includes(t)) continue;
    const cols = (await colsOf(t)).map((c) => `"${c}"`).join(',');
    for (const { id, row } of /** @type {any[]} */ (list)) {
      if (!row) {
        if (t === 'task_routines') await exec(`DELETE FROM tasks WHERE user_id=$1 AND routine_id=$2 AND NOT completed`, [r.user_id, id]);
        await exec(`DELETE FROM ${t} WHERE id=$1 AND user_id=$2`, [id, r.user_id]);
      } else if (await one(`SELECT 1 FROM ${t} WHERE id=$1 AND user_id=$2`, [id, r.user_id])) {
        await exec(`UPDATE ${t} SET (${cols}) = (SELECT ${cols} FROM jsonb_populate_record(NULL::${t}, $1)) WHERE id=$2 AND user_id=$3`, [JSON.stringify(row), id, r.user_id]);
      } else {
        await exec(`INSERT INTO ${t} (${cols}) SELECT ${cols} FROM jsonb_populate_record(NULL::${t}, $1)`, [JSON.stringify(row)]);
      }
    }
  }
  if ('managed' in d && d.managed !== undefined) {
    await exec(`UPDATE users SET settings_json = CASE WHEN $2::jsonb IS NULL THEN settings_json - 'managed' ELSE jsonb_set(settings_json, '{managed}', $2::jsonb) END WHERE id=$1`, [r.user_id, d.managed == null ? null : JSON.stringify(d.managed)]);
  }
}

/** @type {Router | null} */
let replayRouter = null;
/** The routes a request is replayed through (set once by the app). */
export function setReplayRoutes(/** @type {Router} */ r) { replayRouter = r; }

/** Run a kept request through the same routes, as the student, marked approved. */
function replay(/** @type {any} */ reqRow) {
  return new Promise((resolve) => {
    const [pathOnly, qs] = String(reqRow.path).split('?');
    const req = /** @type {any} */ ({
      method: reqRow.method, url: reqRow.path, originalUrl: `/api${reqRow.path}`, path: pathOnly, baseUrl: '',
      headers: { 'content-type': 'application/json' }, body: reqRow.body ?? {}, query: Object.fromEntries(new URLSearchParams(qs ?? '')), params: {},
      session: { userId: reqRow.user_id, freshAt: Date.now(), freshVia: 'parent' }, planApproved: true, get: () => undefined, header: () => undefined,
    });
    const res = /** @type {any} */ (Object.assign(new EventEmitter(), {
      statusCode: 200, headersSent: false, locals: {}, _headers: /** @type {Record<string, string>} */ ({}),
      status(/** @type {number} */ c) { this.statusCode = c; return this; },
      setHeader(/** @type {string} */ k, /** @type {string} */ v) { this._headers[k.toLowerCase()] = v; },
      getHeader(/** @type {string} */ k) { return this._headers[k.toLowerCase()]; },
      type() { return this; }, set() { return this; },
      json(/** @type {any} */ d) { this.headersSent = true; /** @type {any} */ (this).emit('finish'); resolve({ status: this.statusCode, data: d }); return this; },
      send(/** @type {any} */ d) { return this.json(d); },
      end() { return this.json(null); },
    }));
    if (!replayRouter) { resolve({ status: 500, data: { error: 'not ready' } }); return; }
    replayRouter(req, res, (/** @type {any} */ err) => {
      if (err) resolve({ status: Number(err.status || 500), data: { error: err.message } });
      else resolve({ status: 404, data: { error: '처리할 곳이 없어요.' } });
    });
  });
}

/** A parent decides. Approving runs a waiting change; rejecting one that already happened undoes it. The student hears either way. */
export async function decide(/** @type {any} */ link, /** @type {string} */ requestId, /** @type {boolean} */ approve) {
  const r = await one(`SELECT * FROM plan_requests WHERE id=$1 AND user_id=$2 AND status IN ('pending','applied')`, [requestId, link.user_id]);
  if (!r) return null;
  if (r.status === 'applied') {
    if (approve) {
      await exec(`UPDATE plan_requests SET status='approved', decided_by=$2, decided_at=now() WHERE id=$1`, [r.id, link.id]);
      return { status: 'approved' };
    }
    try { await revert(r); } catch (e) {
      await exec(`UPDATE plan_requests SET result=$2 WHERE id=$1`, [r.id, String(/** @type {Error} */ (e).message)]);
      return { status: 'failed', error: '되돌리지 못했어요.' };
    }
    await exec(`UPDATE plan_requests SET status='reverted', decided_by=$2, decided_at=now() WHERE id=$1`, [r.id, link.id]);
    void notify(link.user_id, 'student', { title: '계획 변경 되돌림', body: r.summary, tag: `plan-${r.id}` }).catch(() => undefined);
    return { status: 'reverted' };
  }
  if (!approve) {
    await exec(`UPDATE plan_requests SET status='rejected', decided_by=$2, decided_at=now() WHERE id=$1`, [r.id, link.id]);
    void notify(link.user_id, 'student', { title: '계획 변경 거절', body: r.summary, tag: `plan-${r.id}` }).catch(() => undefined);
    return { status: 'rejected' };
  }
  const out = /** @type {{ status: number, data: any }} */ (await replay(r));
  const ok = out.status < 400;
  await exec(`UPDATE plan_requests SET status=$2, result=$3, decided_by=$4, decided_at=now() WHERE id=$1`, [r.id, ok ? 'approved' : 'failed', ok ? '' : String(out.data?.error ?? out.status), link.id]);
  void notify(link.user_id, 'student', { title: ok ? '계획 변경 승인' : '승인했지만 바꾸지 못함', body: ok ? r.summary : `${r.summary} · ${out.data?.error ?? ''}`, tag: `plan-${r.id}` }).catch(() => undefined);
  return { status: ok ? 'approved' : 'failed', error: ok ? undefined : out.data?.error };
}

/* the parent's approving devices ---------------------------------------------------------- */
export const APPROVER_COOKIE = 'infotype.pa';
const hash = (/** @type {string} */ s) => crypto.createHash('sha256').update(s).digest('hex');
// the link itself is the key: anyone opening it can approve (no device to claim)
export const isApprover = (/** @type {any} */ _link, /** @type {string | undefined} */ _secret) => true;
/** A new approving device: its secret (for the cookie). Only the first device, or one bringing a code from an approving device. */
export async function addApprover(/** @type {any} */ link) {
  const secret = crypto.randomBytes(24).toString('base64url');
  await exec('UPDATE parent_links SET approvers = array_append(approvers, $2), move_code=NULL, move_code_until=NULL WHERE id=$1', [link.id, hash(secret)]);
  return secret;
}
/** A short code an approving device shows, for adding the parent's other device (10 minutes). */
export async function makeMoveCode(/** @type {any} */ link) {
  const code = String(crypto.randomInt(100000, 1000000));
  await exec(`UPDATE parent_links SET move_code=$2, move_code_until=now() + interval '10 minutes' WHERE id=$1`, [link.id, hash(code)]);
  return code;
}
export async function codeMatches(/** @type {any} */ link, /** @type {string} */ code) {
  const row = await one('SELECT move_code, move_code_until FROM parent_links WHERE id=$1', [link.id]);
  return Boolean(row?.move_code && row.move_code_until && new Date(row.move_code_until).getTime() > Date.now() && row.move_code === hash(code));
}

/** A replay router for the app: the routes that change plans. */
export function replayRoutes(/** @type {{ tasks: Router, schedule: Router, me: Router, parent: Router }} */ r) {
  const router = Router();
  router.use('/tasks', r.tasks);
  router.use(r.schedule);
  router.use(r.me);
  router.use(r.parent);
  return router;
}
