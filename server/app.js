// @ts-check
import { carryOverMiddleware } from './lib/carryOver.js';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import compression from 'compression';
import session from 'express-session';
import PgSession from 'connect-pg-simple';
import helmet from 'helmet';
import { config } from './config.js';
import { deferAfterResponse, didEmitLive, pool, requestPoolMiddleware } from './db/pool.js';
import { logger } from './lib/logger.js';
import { HttpError } from './lib/errors.js';
import { cachedStore } from './lib/session-store.js';
import { csrfGuard, requireAuth, requireRecentPasskey, requestLog, shareLimiter } from './middleware.js';

import authRoutes, { passkeyAccountRoutes } from './routes/auth.js';
import meRoutes from './routes/me.js';
import animationRoutes from './routes/animations.js';
import taskRoutes from './routes/tasks.js';
import planningV2Routes from './routes/planning-v2.js';
import scheduleRoutes from './routes/schedule.js';
import projectRoutes from './routes/projects.js';
import shareRoutes from './routes/share.js';
import timetableShareRoutes from './routes/timetableShare.js';
import assessmentRoutes from './routes/assessments.js';
import gradeRoutes from './routes/grades.js';
import memoRoutes from './routes/memos.js';
import curriculumRoutes from './routes/curriculum.js';
import vocabRoutes from './routes/vocab.js';
import fileRoutes from './routes/files.js';
import schoolRoutes from './routes/school.js';
import calendarRoutes, { publicFeed, publicScan } from './routes/calendar.js';
import googleRoutes, { googleCallbacks } from './routes/google.js';
import mailRoutes from './routes/mail.js';
import kakaoRoutes, { kakaoCallback } from './routes/kakao.js';
import searchRoutes from './routes/search.js';
import studyRoutes from './routes/study.js';
import kioskRoutes from './routes/kiosk.js';
import chatRoutes from './routes/chat.js';
import duelRoutes from './routes/duel.js';
import quizRoutes from './routes/quiz.js';
import testRoutes from './routes/testmode.js';
import importRoutes from './routes/import.js';
import lectureRoutes from './routes/lectures.js';
import dailyRoutes from './routes/daily.js';
import materialRoutes from './routes/materials.js';
import greenlampRoutes from './routes/greenlamp.js';
import { publicRoutes as parentPublic, studentRoutes as parentStudent } from './routes/parent.js';
import { planGate, replayRoutes, setReplayRoutes } from './lib/plans.js';
import { clearBusy } from './routes/schedule.js';
import { broadcastLive, bumpLiveSequence, liveSequence, subscribe } from './lib/live.js';
import homeCameraRoutes from './routes/home-camera.js';
import mockExamRoutes, { serveMockFile } from './routes/mock-exams.js';

export function createApp() {
  const app = express();
  // Start the request-local Worker DB context before session middleware touches Postgres.
  app.use(requestPoolMiddleware);
  app.disable('x-powered-by');
  app.set('trust proxy', config.isProd ? 1 : false);

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          baseUri: ["'self'"],
          objectSrc: ["'none'"],
          scriptSrc: ["'self'", "'wasm-unsafe-eval'"], // wasm: the page-text reader in 자료함
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'blob:', 'https://i.ytimg.com', 'https://books.google.com', 'https://books.googleusercontent.com', 'https://www.nl.go.kr', 'https://seoji.nl.go.kr', 'https://covers.openlibrary.org', 'https://search1.kakaocdn.net'],
          connectSrc: ["'self'", 'https://www.googleapis.com', 'stun:'],
          fontSrc: ["'self'", 'data:'],
          frameSrc: ["'self'", 'blob:', 'https://www.youtube-nocookie.com'],
          workerSrc: ["'self'", 'blob:'],
          frameAncestors: ["'self'"],
          upgradeInsecureRequests: config.isProd ? [] : null,
        },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  // Smaller answers travel faster (the live event stream is left alone).
  app.use(compression({ filter: (req, res) => !String(res.getHeader('Content-Type') || '').includes('event-stream') && !req.path.endsWith('/events') && compression.filter(req, res) }));
  app.use(requestLog);
  app.use(express.json({ limit: '8mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  // Direct mode: when the Pages proxy is down (Cloudflare daily limit), the site calls this API straight from
  // its own origin. Safari blocks third-party cookies there, so the session cookie travels in a header instead.
  const siteOrigin = new URL(config.baseUrl).origin;
  const directOrigins = new Set([siteOrigin, ...String(process.env.DIRECT_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)]);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (!origin || !directOrigins.has(origin) || req.headers.host === new URL(origin).host) return next();
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Expose-Headers', 'X-Infotype-Session');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, X-CSRF-Token, X-Infotype-Session, Idempotency-Key');
      res.setHeader('Access-Control-Max-Age', '600');
      return res.status(204).end();
    }
    const token = req.headers['x-infotype-session'];
    if (typeof token === 'string' && /^[A-Za-z0-9%._\-]{10,400}$/.test(token)) req.headers.cookie = `infotype.sid=${token}`;
    const setHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => {
      if (String(name).toLowerCase() === 'set-cookie') {
        const list = Array.isArray(value) ? value : [String(value)];
        const sid = list.map((c) => /^infotype\.sid=([^;]+)/.exec(String(c))?.[1]).find(Boolean);
        if (sid) setHeader('X-Infotype-Session', sid);
      }
      return setHeader(name, value);
    };
    next();
  });

  // Worker isolates do not share process memory: use the database-backed store directly there.
  const Store = config.isWorker ? PgSession(session) : cachedStore(PgSession(session));
  const PgStore = /** @type {ReturnType<typeof PgSession>} */ (Store);
  app.use(
    session({
      name: 'infotype.sid',
      secret: config.sessionSecret,
      resave: false,
      saveUninitialized: false,
      rolling: true,
      store: new PgStore({ pool, tableName: 'user_sessions', createTableIfMissing: !config.isWorker, pruneSessionInterval: config.isWorker || config.isTest ? false : 60 * 15 }),
      cookie: { httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: 1000 * 60 * 60 * 12 },
    }),
  );

  // Public endpoints -------------------------------------------------------
  app.get('/api/health', async (_req, res) => {
    try {
      await pool.query('select 1');
      res.json({ ok: true, service: 'INFOtype', version: 2, commit: (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || null, database: 'connected', storage: config.storage.driver, time: new Date().toISOString() });
    } catch {
      res.status(503).json({ ok: false, service: 'INFOtype', database: 'unavailable' });
    }
  });
  app.get('/calendar/feed/:file', publicFeed);
  app.post('/calendar/feed/:file', shareLimiter, publicScan);
  app.get('/api/mock-files/:id/:kind', serveMockFile);
  app.use('/api/share', shareRoutes);
  // A class timetable shared by link (read-only, any week).
  app.get('/api/tt/:token', shareLimiter, async (req, res) => {
    const { sharedWeek } = await import('./lib/ttShare.js');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.json(await sharedWeek(String(req.params.token), Number(req.query.w) || 0));
  });
  // 학부모 확인 page (read-only, by link)
  app.use('/api/parent-view', shareLimiter, parentPublic);
  app.use('/api/auth', authRoutes);
  // OAuth providers redirect back with GET; they authenticate via session + state.
  app.use('/api/integrations', googleCallbacks, kakaoCallback);

  // Everything else requires a signed-in session and a CSRF token on writes.
  app.use('/api', requireAuth, csrfGuard, carryOverMiddleware);
  // One authenticated event stream per device. Mutations broadcast to every open
  // student/parent/kiosk screen so cached views refresh without slow polling.
  app.get('/api/live', (req, res) => {
    // A long-lived SSE request keeps a Worker invocation alive and consumes its CPU
    // budget for heartbeats. Workers use the durable 15-second change cursor instead.
    if (config.isWorker) return res.status(204).end();
    return subscribe(req.session.userId, req, res);
  });
  // The cursor is stored in Postgres so devices routed to different Worker isolates
  // still notice each other's successful saves.
  app.get('/api/live/state', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ sequence: await liveSequence(req.session.userId) });
  });
  // any save drops the kept timetable answers of that student (before and after it runs)
  app.use('/api', (req, res, next) => {
    const uid = req.session?.userId;
    if (uid && req.method !== 'GET') { clearBusy(uid); res.on('finish', () => clearBusy(uid)); }
    next();
  });
  // Camera-pairing messages contain no saved user data; keep this ephemeral transport
  // session/CSRF protected without triggering a passkey prompt every polling cycle.
  // Raspberry Pi home-camera pairing is intentionally not part of the Worker migration.
  if (!config.isWorker) app.use('/api/home-camera', homeCameraRoutes);
  // turning notifications on (and the parent links list) needs no keychain prompt; making or deleting links does
  app.use('/api', (req, res, next) => (req.method === 'GET' || req.path.startsWith('/push/') ? parentStudent(req, res, next) : next()));
  app.use('/api', requireRecentPasskey);
  // a repeating plan changes only with a parent's approval (once a parent has claimed a link)
  app.use('/api', planGate);
  // Persist a per-user cursor before each authorised write is processed. This lets
  // clients connected to another Worker isolate detect the completed save.
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET' || !req.session?.userId) return next();
    const userId = req.session.userId;
    const runAfterResponse = deferAfterResponse();
    const finishLiveUpdate = () => {
      if (res.statusCode < 400 && !didEmitLive()) {
        runAfterResponse(async () => {
          const sequence = await bumpLiveSequence(userId);
          broadcastLive(userId, { type: 'changed', sequence });
        });
      } else {
        runAfterResponse(async () => undefined);
      }
    };
    res.once('finish', finishLiveUpdate);
    res.once('close', () => runAfterResponse(async () => undefined));
    next();
  });
  setReplayRoutes(replayRoutes({ tasks: taskRoutes, schedule: scheduleRoutes, me: meRoutes, parent: parentStudent }));
  app.use('/api', parentStudent);
  // Apple Calendar is no longer written to automatically: the site's own schedule is the calendar.
  app.use('/api', passkeyAccountRoutes);
  app.use('/api', meRoutes);
  app.use('/api/animations', animationRoutes);
  app.use('/api/tasks', taskRoutes);
  app.use('/api/planning-v2', planningV2Routes);
  app.use('/api', scheduleRoutes);
  app.use('/api/projects', projectRoutes);
  app.use('/api/assessments', assessmentRoutes);
  app.use('/api/gradebooks', gradeRoutes);
  app.use('/api/memos', memoRoutes);
  app.use('/api', curriculumRoutes);
  app.use('/api/vocab', vocabRoutes);
  app.use('/api/files', fileRoutes);
  app.use('/api/school', schoolRoutes);
  app.use('/api/calendar', calendarRoutes);
  app.use('/api/integrations', googleRoutes, mailRoutes, kakaoRoutes, greenlampRoutes);
  app.use('/api/search', searchRoutes);
  app.use('/api/import', importRoutes);
  app.use('/api/lectures', lectureRoutes);
  app.use('/api', dailyRoutes);
  app.use('/api/materials', materialRoutes);
  app.use('/api/mock-exams', mockExamRoutes);
  app.use('/api/timetable-share', timetableShareRoutes);
  app.use('/api', studyRoutes);
  app.use('/api', kioskRoutes);
  app.use('/api', chatRoutes);
  app.use('/api', duelRoutes);
  app.use('/api', quizRoutes);
  app.use('/api', testRoutes);
  app.use('/api', (_req, _res, next) => next(new HttpError(404, '알 수 없는 API 경로입니다.')));

  // Optional single-host mode: serve the built web app when present.
  if (!config.isWorker && fs.existsSync(path.join(config.webDist, 'index.html'))) {
    app.use(express.static(config.webDist, { index: false, maxAge: '1y', immutable: true, setHeaders: noCacheHtml }));
    app.get('/{*splat}', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.webDist, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}

/** @param {import('express').Response} res @param {string} file */
function noCacheHtml(res, file) {
  if (file.endsWith('.html') || file.endsWith('sw.js') || file.endsWith('manifest.webmanifest')) res.setHeader('Cache-Control', 'no-cache');
}

/** @type {import('express').ErrorRequestHandler} */
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);
  let status = Number(err.status || err.statusCode || 500);
  let message = err instanceof HttpError ? err.message : '';
  if (err.code === 'LIMIT_FILE_SIZE') {
    status = 413;
    message = `파일은 ${Math.round(config.storage.maxFileBytes / 1024 / 1024)}MB 이하만 올릴 수 있어요.`;
  } else if (err.type === 'entity.too.large') {
    status = 413;
    message = '요청이 너무 큽니다.';
  } else if (err.code === '22P02') {
    status = 400;
    // Say which value was wrong and where, so the cause can be found from the message alone.
    const what = String(err.message || '').match(/type (\w+(?: \w+)?): "([^"]{0,40})/);
    logger.warn({ path: req.path, method: req.method, err: err.message, where: err.where }, 'invalid input');
    message = `잘못된 항목 형식입니다. (${req.method} ${req.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, ':id')}${what ? ` · ${what[1]} "${what[2]}"` : ''})`;
  } else if (err.code === '23503') {
    // Tell the logs which table/constraint rejected the row, so a bad link is easy to find.
    logger.warn({ path: req.path, table: err.table, constraint: err.constraint, detail: err.detail }, 'foreign key violation');
    status = 400;
    message = '연결하려는 항목을 찾을 수 없습니다.';
  } else if (err.code === '23505') {
    status = 409;
    message = '이미 같은 항목이 있습니다.';
  }
  if (status >= 500) logger.error({ err, path: req.path }, 'request failed');
  if (!message) message = status >= 500 ? '요청을 처리하지 못했어요. 잠시 후 다시 시도해 주세요.' : String(err.message || '요청을 처리할 수 없습니다.');
  if (req.path.startsWith('/api/')) {
    return res.status(status).json({ error: message, code: err.code && typeof err.code === 'string' && /^[A-Z_]+$/.test(err.code) ? err.code : undefined, details: config.isProd ? undefined : err.details });
  }
  res.status(status).type('text').send(message);
}
