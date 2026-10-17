'use strict';
require('dotenv').config();
require('express-async-errors');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const express = require('express');
const session = require('express-session');
const { Pool, types } = require('pg');
types.setTypeParser(1082, value => value); // PostgreSQL DATE stays YYYY-MM-DD
const PgSession = require('connect-pg-simple');
const helmet = require('helmet');
const multer = require('multer');
const cron = require('node-cron');
const ical = require('node-ical');
const { google } = require('googleapis');
const { ImapFlow } = require('imapflow');
const { createDAVClient } = require('tsdav');
const { rateLimit } = require('express-rate-limit');
const {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} = require('@simplewebauthn/server');

const app = express();
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(os.tmpdir(), 'infotype-uploads');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
fs.mkdirSync(UPLOAD_DIR, { recursive: true, mode: 0o700 });
const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DERIVED_RP_ID = new URL(BASE_URL).hostname.toLowerCase();
// Be tolerant of common dashboard mistakes such as RP_ID="RP_ID infotype.netlify.app".
const CONFIGURED_RP_ID = String(process.env.RP_ID || '').trim()
  .replace(/^["']|["']$/g, '')
  .replace(/^RP_ID[\s=:]+/i, '')
  .trim()
  .split(/\s+/)[0]
  .toLowerCase();
const RP_ID = CONFIGURED_RP_ID && /^[a-z0-9.-]+$/.test(CONFIGURED_RP_ID) &&
  (DERIVED_RP_ID === CONFIGURED_RP_ID || DERIVED_RP_ID.endsWith('.' + CONFIGURED_RP_ID))
  ? CONFIGURED_RP_ID
  : DERIVED_RP_ID;
const PostgresSessionStore = PgSession(session);
if (process.env.NODE_ENV === 'production' && (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32)) {
  throw new Error('Production requires SESSION_SECRET with at least 32 characters.');
}
const SESSION_SECRET = process.env.SESSION_SECRET || 'local-development-secret-change-before-deploy-2026';
if (process.env.NODE_ENV === 'production' && BASE_URL.startsWith('http://')) {
  throw new Error('Production BASE_URL must use HTTPS.');
}
if (process.env.NODE_ENV === 'production' && (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)) { throw new Error('Production requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY for private file storage.'); }
if (process.env.NODE_ENV === 'production' && !process.env.TOKEN_ENCRYPTION_KEY) {
  throw new Error('Production requires a stable TOKEN_ENCRYPTION_KEY (generate with: openssl rand -base64 32).');
}
app.disable('x-powered-by');
app.set('trust proxy', process.env.NODE_ENV === 'production' ? 1 : false);

if (!process.env.DATABASE_URL && process.env.NODE_ENV === 'production') throw new Error('Production requires DATABASE_URL pointing to Supabase PostgreSQL (use the Supabase session pooler URI).');
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'disable' ? false : { rejectUnauthorized: false },
  max: Number(process.env.DATABASE_POOL_MAX || 5),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
});
pool.on('error', (err) => console.error('[INFOtype PostgreSQL pool]', err.message));
const sqlPlaceholders = (sql) => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
const db = {
  prepare(sql) {
    const statement = sqlPlaceholders(sql);
    return {
      async get(...params) { const r = await pool.query(statement, params); const row = r.rows[0]; if (row && row.c !== undefined) row.c = Number(row.c); return row; },
      async all(...params) { const r = await pool.query(statement, params); return r.rows; },
      async run(...params) { const r = await pool.query(statement, params); return { changes: r.rowCount, rows: r.rows }; },
    };
  },
};
let encryptionKey;
function loadEncryptionKey() {
  if (process.env.TOKEN_ENCRYPTION_KEY) {
    const raw = Buffer.from(process.env.TOKEN_ENCRYPTION_KEY, 'base64');
    if (raw.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key.');
    return raw;
  }
  const keyPath = path.join(DATA_DIR, 'token-encryption.key');
  if (fs.existsSync(keyPath)) return fs.readFileSync(keyPath);
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key, { mode: 0o600, flag: 'wx' });
  return key;
}
encryptionKey = loadEncryptionKey();
function encryptText(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString('base64');
}
function decryptText(value) {
  const packed = Buffer.from(value, 'base64');
  const iv = packed.subarray(0, 12);
  const tag = packed.subarray(12, 28);
  const encrypted = packed.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}
function encryptJSON(value) { return encryptText(JSON.stringify(value)); }
function decryptJSON(value) { return JSON.parse(decryptText(value)); }
const phoneHash = (phone) => crypto.createHmac('sha256', SESSION_SECRET).update(phone).digest('hex');
const dobHash = (dob) => crypto.createHmac('sha256', encryptionKey).update(`dob:${dob}`).digest('hex');
const uuid = () => crypto.randomUUID();
const nowISO = () => new Date().toISOString();
const todayKST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const clampInt = (v, min, max, fallback = min) => Math.max(min, Math.min(max, Number.isFinite(Number(v)) ? Math.round(Number(v)) : fallback));
const validDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0,10) === s;
const normalizePhone = (input) => {
  let n = String(input || '').replace(/[\s()-]/g, '');
  if (/^10\d{8}$/.test(n)) n = `+82${n}`;
  if (n.startsWith('010') || n.startsWith('011') || n.startsWith('016') || n.startsWith('017') || n.startsWith('018') || n.startsWith('019')) n = `+82${n.slice(1)}`;
  if (n.startsWith('82') && !n.startsWith('+')) n = `+${n}`;
  if (!/^\+[1-9]\d{7,14}$/.test(n)) throw Object.assign(new Error('국가번호를 포함한 전화번호를 확인해 주세요. 예: +821012345678'), { status: 400 });
  return n;
};
const maskPhone = (phone) => {
  const digits = String(phone || '');
  return digits.length > 7 ? `${digits.slice(0, 5)}••••${digits.slice(-2)}` : '등록된 번호';
};
async function getUser(userId) {
  return (await db.prepare('SELECT * FROM users WHERE id = ?').get(userId));
}
function userSettings(user) {
  try { return typeof user?.settings_json === 'string' ? JSON.parse(user.settings_json || '{}') : (user?.settings_json || {}); } catch { return {}; }
}
function parseJSONValue(value, fallback) { try { return typeof value === 'string' ? JSON.parse(value || JSON.stringify(fallback)) : (value ?? fallback); } catch { return fallback; } }
async function getIntegration(userId, provider) {
  const row = (await db.prepare('SELECT tokens_enc FROM integrations WHERE user_id=? AND provider=?').get(userId, provider));
  if (!row) return null;
  try { return decryptJSON(row.tokens_enc); } catch { return null; }
}
async function saveIntegration(userId, provider, tokens) {
  (await db.prepare(`INSERT INTO integrations(user_id,provider,tokens_enc,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(user_id,provider) DO UPDATE SET tokens_enc=excluded.tokens_enc, updated_at=excluded.updated_at`)
    .run(userId, provider, encryptJSON(tokens), nowISO()));
}
async function getPasskeys(userId) {
  return (await db.prepare('SELECT id,credential_id,device_type,backed_up,created_at,last_used_at,transports_json FROM passkeys WHERE user_id=? ORDER BY created_at').all(userId));
}
function taskRow(row) {
  return row ? { ...row, completed: Boolean(row.completed), duration_minutes: Number(row.duration_minutes), priority: row.priority || 'normal' } : row;
}
function assessmentRow(row) {
  return row ? { ...row, report_required: Boolean(row.report_required), weight: Number(row.weight), progress: Number(row.progress), score: row.score == null ? null : Number(row.score) } : row;
}
function gradeRow(row) {
  if (!row) return row;
  const written = Number(row.written_score || 0), performance = Number(row.performance_score || 0);
  const ww = Number(row.written_weight || 0), pw = Number(row.performance_weight || 0);
  return { ...row, written_score: written, performance_score: performance, written_weight: ww, performance_weight: pw,
    total_score: Math.round((written * ww / 100 + performance * pw / 100) * 10) / 10 };
}
async function ensureTaskAccess(userId, taskId) {
  return (await db.prepare('SELECT * FROM tasks WHERE id=? AND user_id=?').get(taskId, userId));
}
function safeName(name) {
  return path.basename(String(name || 'file')).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 180) || 'file';
}
function storageConfig() {
  const base = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = process.env.SUPABASE_STORAGE_BUCKET || 'infotype-files';
  if (!base || !key) throw Object.assign(new Error('Supabase Storage 설정이 필요합니다. Render에 SUPABASE_URL과 SUPABASE_SERVICE_ROLE_KEY를 설정하세요.'), { status: 503 });
  return { base, key, bucket };
}
async function uploadStorageObject(objectPath, buffer, mimeType) {
  const { base, key, bucket } = storageConfig();
  const response = await fetch(`${base}/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath.split('/').map(encodeURIComponent).join('/')}`, {
    method: 'POST', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': mimeType || 'application/octet-stream', 'x-upsert': 'false' }, body: buffer,
  });
  if (!response.ok) { const detail = await response.text().catch(() => ''); throw Object.assign(new Error(`Supabase Storage 업로드 실패 (${response.status}) ${detail.slice(0,300)}`), { status: 502 }); }
}
async function downloadStorageObject(objectPath) {
  const { base, key, bucket } = storageConfig();
  const response = await fetch(`${base}/storage/v1/object/${encodeURIComponent(bucket)}/${objectPath.split('/').map(encodeURIComponent).join('/')}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  if (!response.ok) return null;
  return { buffer: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get('content-type') || 'application/octet-stream' };
}
async function deleteStorageObject(objectPath) {
  if (!objectPath) return;
  const { base, key, bucket } = storageConfig();
  const response = await fetch(`${base}/storage/v1/object/${encodeURIComponent(bucket)}`, { method: 'DELETE', headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: [objectPath] }) });
  if (!response.ok && response.status !== 404) throw Object.assign(new Error(`Supabase Storage 삭제 실패 (${response.status})`), { status: 502 });
}
async function fileRecord(userId, diskFile, fields = {}) {
  const originalName = safeName(fields.original_name || diskFile.originalname || diskFile.originalName || 'file');
  const id = uuid();
  const storedName = `${userId}/${id}${path.extname(originalName).slice(0,16)}`;
  let buffer = diskFile.buffer;
  if (!Buffer.isBuffer(buffer) && diskFile.path) buffer = await fs.promises.readFile(diskFile.path);
  if (!Buffer.isBuffer(buffer)) throw Object.assign(new Error('업로드 파일 내용을 읽을 수 없습니다.'), { status: 400 });
  const size = Number(diskFile.size || buffer.length);
  const mimeType = diskFile.mimetype || fields.mime_type || 'application/octet-stream';
  try {
    await uploadStorageObject(storedName, buffer, mimeType);
    await db.prepare(`INSERT INTO files(id,user_id,project_id,assessment_id,original_name,stored_name,storage_path,mime_type,size,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(id, userId, fields.project_id || null, fields.assessment_id || null, originalName, storedName, storedName, mimeType, size, nowISO());
  } catch (error) {
    await deleteStorageObject(storedName).catch(() => {});
    throw error;
  } finally {
    if (diskFile.path) await fs.promises.unlink(diskFile.path).catch(() => {});
  }
  return await db.prepare('SELECT * FROM files WHERE id=?').get(id);
}
const toPublicFile = (r) => ({ id:r.id, project_id:r.project_id, assessment_id:r.assessment_id, original_name:r.original_name,
  mime_type:r.mime_type, size:Number(r.size||0), created_at:r.created_at, extension:path.extname(r.original_name).slice(1).toLowerCase(), drive_synced:Boolean(r.google_drive_file_id) });
function getGoogleClient(redirectOverride) {
  const redirect = redirectOverride || process.env.GOOGLE_REDIRECT_URI || BASE_URL + '/api/integrations/google/callback';
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) throw Object.assign(new Error('Google OAuth Client ID와 Client Secret 설정이 필요합니다.'), { status: 503 });
  return new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, redirect);
}
function getKakaoRedirect() { return process.env.KAKAO_REDIRECT_URI || `${BASE_URL}/api/integrations/kakao/callback`; }
function normalizeAppleCalendarUrl(input) {
  let raw=String(input||'').trim();if(raw.startsWith('webcal://'))raw='https://'+raw.slice(9);
  let url;try{url=new URL(raw);}catch{throw Object.assign(new Error('Apple 캘린더의 공개 구독 URL을 확인해 주세요.'),{status:400});}
  const host=url.hostname.toLowerCase();
  if(url.protocol!=='https:'||!(host==='icloud.com'||host.endsWith('.icloud.com'))||url.username||url.password||url.port)throw Object.assign(new Error('https://…icloud.com 형식의 Apple 캘린더 공개 구독 URL만 사용할 수 있어요.'),{status:400});
  return url.toString();
}
async function fetchAppleCalendarText(input) {
  let url=normalizeAppleCalendarUrl(input);
  for(let redirects=0;redirects<=3;redirects++){
    const response=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(12000),headers:{Accept:'text/calendar,text/plain;q=0.9,*/*;q=0.1'}});
    if([301,302,303,307,308].includes(response.status)){
      if(redirects===3)throw Object.assign(new Error('Apple 캘린더 주소의 리디렉션이 너무 많아요.'),{status:502});
      const location=response.headers.get('location');if(!location)throw Object.assign(new Error('Apple 캘린더 주소를 열 수 없어요.'),{status:502});
      url=normalizeAppleCalendarUrl(new URL(location,url).toString());continue;
    }
    if(!response.ok)throw Object.assign(new Error('Apple 캘린더를 불러오지 못했어요 (HTTP '+response.status+'). 공개 구독 링크인지 확인해 주세요.'),{status:502});
    const declared=Number(response.headers.get('content-length')||0);if(declared>5*1024*1024)throw Object.assign(new Error('캘린더 파일은 5MB 이하만 지원해요.'),{status:413});
    const text=await response.text();if(Buffer.byteLength(text,'utf8')>5*1024*1024)throw Object.assign(new Error('캘린더 파일은 5MB 이하만 지원해요.'),{status:413});return text;
  }
  throw Object.assign(new Error('Apple 캘린더를 불러오지 못했어요.'),{status:502});
}
function calendarItemIsAllDay(item) {
  const raw=String(item?.startDate?.toString?.()||item?.startDate||'').trim();
  return !!(
    item?.datetype==='date' || item?.datetype==='DATE' ||
    item?.startDate?.dateOnly===true || item?.startDate?.isDate===true ||
    item?.startDate?.type==='DATE' || item?.start?.dateOnly===true ||
    /^\d{8}$/.test(raw) || /^\d{4}-\d{2}-\d{2}$/.test(raw)
  );
}
function calendarItemDate(item,start) {
  const raw=String(item?.startDate?.toString?.()||item?.startDate||'').trim();
  if(calendarItemIsAllDay(item)) {
    const m=raw.match(/^(\d{4})-?(\d{2})-?(\d{2})/);
    if(m)return m[1]+'-'+m[2]+'-'+m[3];
    if(start instanceof Date&&!Number.isNaN(start.getTime()))return start.toISOString().slice(0,10);
  }
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(start);
}
function calendarItemTime(item,start) {
  if(calendarItemIsAllDay(item))return '';
  return new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(start);
}
async function parseAppleCalendar(userId,fromDate,toDate) {
  const stored=await getIntegration(userId,'apple_calendar');if(!stored?.url)return {connected:false,events:[]};
  const parsed=ical.parseICS(await fetchAppleCalendarText(stored.url)),events=[];
  for(const item of Object.values(parsed)){
    if(item.type!=='VEVENT'||!item.start||!item.summary)continue;
    const start=item.start instanceof Date?item.start:new Date(item.start);if(Number.isNaN(start.getTime()))continue;
    const date=calendarItemDate(item,start);if(date<fromDate||date>toDate)continue;
    const time=calendarItemTime(item,start);
    const end=item.end?(item.end instanceof Date?item.end:new Date(item.end)):null;
    events.push({uid:String(item.uid||item.id||date+'-'+item.summary).slice(0,500),title:String(item.summary).slice(0,220),description:String(item.description||'').slice(0,2000),date,time,endTime:end&&!Number.isNaN(end.getTime())?new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(end):'',endDate:end&&!Number.isNaN(end.getTime())?new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(end):date});
  }
  return {connected:true,events};
}
async function mirrorFileToDrive(userId,file,buffer) {
  if(!(await getIntegration(userId,'google')))return {synced:false,skipped:true};
  try{
    const drive=await getAuthedDrive(userId);
    const created=await drive.files.create({requestBody:{name:file.original_name,mimeType:file.mime_type||'application/octet-stream',appProperties:{infotypeFileId:String(file.id)}},media:{mimeType:file.mime_type||'application/octet-stream',body:Readable.from([buffer])},fields:'id,webViewLink'});
    await db.prepare('UPDATE files SET google_drive_file_id=? WHERE id=? AND user_id=?').run(created.data.id,file.id,userId);
    file.google_drive_file_id=created.data.id;return {synced:true};
  }catch(error){console.error('[INFOtype Google Drive mirror]',error.message);return {synced:false,error:'Google Drive 저장에 실패했어요. Drive 연결을 다시 승인했는지 확인해 주세요.'};}
}
async function buildCalendarEvents(userId, fromDate, toDate) {
  const tasks = (await db.prepare('SELECT * FROM tasks WHERE user_id=? AND due_date BETWEEN ? AND ? ORDER BY due_date,start_time').all(userId, fromDate, toDate));
  const assessments = (await db.prepare('SELECT * FROM assessments WHERE user_id=? AND deadline BETWEEN ? AND ?').all(userId, fromDate, toDate));
  const projects = (await db.prepare('SELECT * FROM projects WHERE user_id=? AND due_date BETWEEN ? AND ?').all(userId, fromDate, toDate));
  const out = [];
  for (const t of tasks) out.push({ uid:`task-${t.id}@infotype`, title:t.title, description:t.description || '', date:t.due_date, time:t.start_time || '09:00', duration:Number(t.duration_minutes || 30), completed:Boolean(t.completed) });
  for (const a of assessments) if (a.deadline) out.push({ uid:`assessment-${a.id}@infotype`, title:`수행평가 마감 · ${a.title}`, description:`${a.subject} / 반영 비율 ${a.weight}%`, date:a.deadline, time:'23:00', duration:30, completed:a.status==='submitted' });
  for (const p of projects) if (p.due_date) out.push({ uid:`project-${p.id}@infotype`, title:`프로젝트 마감 · ${p.title}`, description:p.description || '', date:p.due_date, time:'18:00', duration:30, completed:p.status==='done' });
  return out.sort((a,b)=>`${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`));
}
function escapeICS(value) { return String(value || '').replace(/\\/g,'\\\\').replace(/\n/g,'\\n').replace(/,/g,'\\,').replace(/;/g,'\\;'); }
function toICSDate(date, time = '00:00') {
  const [y,m,d] = date.split('-'); const [hh,mm] = time.split(':');
  return `${y}${m}${d}T${hh}${mm}00`;
}
function makeICS(events) {
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//INFOtype//Personal Workspace//KO','CALSCALE:GREGORIAN','METHOD:PUBLISH'];
  for (const e of events) {
    const start = toICSDate(e.date, e.time);
    const endDate = new Date(`${e.date}T${e.time}:00+09:00`);
    endDate.setMinutes(endDate.getMinutes() + Number(e.duration || 30));
    const end = toICSDate(new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(endDate),
      `${String(endDate.getHours()).padStart(2,'0')}:${String(endDate.getMinutes()).padStart(2,'0')}`);
    lines.push('BEGIN:VEVENT',`UID:${e.uid}`,`DTSTAMP:${toICSDate(todayKST(),'00:00')}Z`,`DTSTART;TZID=Asia/Seoul:${start}`,`DTEND;TZID=Asia/Seoul:${end}`,`SUMMARY:${escapeICS(e.title)}`,`DESCRIPTION:${escapeICS(e.description)}`,`STATUS:${e.completed?'COMPLETED':'CONFIRMED'}`,'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

app.use(helmet({
  contentSecurityPolicy: { directives: {
    defaultSrc: ["'self'"], baseUri:["'self'"], objectSrc:["'self'",'blob:'],
    scriptSrc:["'self'","'unsafe-inline'"], styleSrc:["'self'","'unsafe-inline'"], imgSrc:["'self'",'data:','blob:'],
    connectSrc:["'self'"], fontSrc:["'self'",'data:'], frameSrc:["'self'",'blob:'], workerSrc:["'self'",'blob:'],
    upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null,
  } }, crossOriginEmbedderPolicy: false,
}));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit:'1mb' }));
app.use(session({
  name: 'infotype.sid', secret: SESSION_SECRET, resave: false, saveUninitialized: false,
  store: new PostgresSessionStore({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
  cookie: { httpOnly:true, sameSite:'lax', secure:process.env.NODE_ENV==='production', maxAge: 1000*60*60*24*14 },
}));
const authLimiter = rateLimit({ windowMs: 15*60*1000, limit: 10, standardHeaders:'draft-7', legacyHeaders:false, message:{ error:'요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.' } });
const upload = multer({
  storage: multer.diskStorage({ destination: UPLOAD_DIR, filename: (req,file,cb) => cb(null, `${uuid()}${path.extname(safeName(file.originalname)).slice(0,16)}`) }),
  limits: { fileSize: 100*1024*1024, files: 20 },
  fileFilter: (req,file,cb) => {
    const ext = path.extname(safeName(file.originalname)).toLowerCase();
    if (['.exe','.com','.dll','.msi','.dmg','.app','.apk','.scr'].includes(ext)) return cb(Object.assign(new Error('실행 파일은 업로드할 수 없습니다.'),{status:400}));
    cb(null, true);
  },
});
const memoryUpload = multer({ storage:multer.memoryStorage(), limits:{fileSize:10*1024*1024,files:1} });
const driveUpload = multer({ storage:multer.memoryStorage(), limits:{fileSize:100*1024*1024,files:1}, fileFilter:(req,file,cb)=>{const ext=path.extname(safeName(file.originalname)).toLowerCase();if(['.exe','.com','.dll','.msi','.dmg','.app','.apk','.scr'].includes(ext))return cb(Object.assign(new Error('실행 파일은 업로드할 수 없습니다.'),{status:400}));cb(null,true);} });
const asyncRoute = (fn) => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);
function csrfGuard(req,res,next) {
  if (['GET','HEAD','OPTIONS'].includes(req.method)) return next();
  const sent = req.get('x-csrf-token');
  if (!sent || !req.session.csrfToken || sent !== req.session.csrfToken) return res.status(403).json({error:'보안 토큰이 만료되었습니다. 새로고침 후 다시 시도해 주세요.'});
  next();
}
function requireAuth(req,res,next) {
  if (!req.session.userId) return res.status(401).json({error:'로그인이 필요합니다.', code:'AUTH_REQUIRED'});
  next();
}
app.get('/api/health', async (req,res)=>{ try { await pool.query('select 1'); res.json({ ok:true, service:'INFOtype', database:'connected', time:nowISO() }); } catch (error) { console.error('[INFOtype health]', error.message); res.status(503).json({ ok:false, service:'INFOtype', database:'unavailable' }); } });
app.get('/api/auth/csrf', (req,res)=>{
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(32).toString('base64url');
  res.json({ csrfToken:req.session.csrfToken });
});

app.post('/api/auth/register', authLimiter, asyncRoute(async(req,res)=>{
  const setupSecret = String(req.body.setupSecret || '');
  const configuredSecret = process.env.INITIAL_REGISTRATION_SECRET || '';
  if (!configuredSecret) return res.status(503).json({error:'최초 등록 보안키가 서버에 설정되지 않았습니다. 관리자 설정이 필요합니다.'});
  const supplied = Buffer.from(setupSecret, 'utf8');
  const expected = Buffer.from(configuredSecret, 'utf8');
  if (!supplied.length || supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return res.status(401).json({error:'최초 등록 보안키가 올바르지 않습니다.'});
  let phone;
  try { phone = normalizePhone(req.body.phone); } catch (e) { return res.status(e.status||400).json({error:e.message}); }
  const dob = String(req.body.dob || '').trim();
  if (!validDate(dob) || new Date(dob + 'T00:00:00Z').getTime() > Date.now()) return res.status(400).json({error:'생년월일을 확인해 주세요.'});
  const hash = phoneHash(phone);
  const dobDigest = dobHash(dob);
  let user = await db.prepare('SELECT * FROM users WHERE phone_hash=?').get(hash);
  const totalUsers = (await db.prepare('SELECT count(*) c FROM users').get()).c;
  if (!user && totalUsers > 0) return res.status(403).json({error:'최초 계정은 이미 만들어졌습니다. 등록된 패스키로 로그인해 주세요.'});
  if (user) {
    const passkeyCount = (await db.prepare('SELECT count(*) c FROM passkeys WHERE user_id=?').get(user.id)).c;
    if (passkeyCount > 0) return res.status(409).json({error:'이미 패스키가 등록된 계정입니다. 패스키로 로그인해 주세요.'});
    if (user.dob_hash && user.dob_hash !== dobDigest) return res.status(401).json({error:'휴대전화 번호 또는 생년월일을 확인해 주세요.'});
    if (!user.dob_hash) await db.prepare('UPDATE users SET dob_hash=? WHERE id=?').run(dobDigest,user.id);
  } else {
    const id = uuid();
    await db.prepare('INSERT INTO users(id,phone_hash,phone_enc,dob_hash,settings_json,calendar_token,created_at) VALUES(?,?,?,?,?,?,?)').run(id,hash,encryptText(phone),dobDigest,'{}',crypto.randomBytes(32).toString('base64url'),nowISO());
    user = await getUser(id);
  }
  await new Promise((resolve,reject)=>req.session.regenerate(err=>err?reject(err):resolve()));
  req.session.userId = user.id;
  req.session.recoveryMode = false;
  req.session.csrfToken = crypto.randomBytes(32).toString('base64url');
  res.json({ok:true,setupRequired:true,csrfToken:req.session.csrfToken});
}));

app.get('/api/auth/passkey/config',(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.json({rpId:RP_ID,origin:BASE_URL,secureOrigin:BASE_URL.startsWith('https://')});
});
app.post('/api/auth/passkey/options', authLimiter, asyncRoute(async(req,res)=>{
  const options = await generateAuthenticationOptions({ rpID:RP_ID, userVerification:'required', allowCredentials:[] });
  req.session.webauthnChallenge = options.challenge;
  req.session.webauthnMode = 'authentication';
  res.json(options);
}));
app.post('/api/auth/passkey/verify', authLimiter, asyncRoute(async(req,res)=>{
  const response = req.body.response;
  const challenge = req.session.webauthnChallenge;
  if (!challenge || req.session.webauthnMode !== 'authentication' || !response?.id) return res.status(400).json({error:'인증 요청이 만료되었습니다. 다시 시도해 주세요.'});
  const passkey = (await db.prepare('SELECT * FROM passkeys WHERE credential_id=?').get(response.id));
  if (!passkey) return res.status(401).json({error:'이 기기에 등록된 INFOtype 패스키를 찾을 수 없습니다.'});
  const user = (await getUser(passkey.user_id));
  try {
    const result = await verifyAuthenticationResponse({
      response, expectedChallenge:challenge, expectedOrigin:BASE_URL, expectedRPID:RP_ID, requireUserVerification:true,
      credential:{ id:passkey.credential_id, publicKey:Buffer.from(passkey.public_key,'base64url'), counter:Number(passkey.counter), transports:parseJSONValue(passkey.transports_json,[]) },
      ...(response.response?.userHandle ? { expectedUserHandle:Buffer.from(user.id) } : {}),
    });
    if (!result.verified) return res.status(401).json({error:'패스키 인증에 실패했습니다.'});
    (await db.prepare('UPDATE passkeys SET counter=?,last_used_at=? WHERE id=?').run(result.authenticationInfo.newCounter,nowISO(),passkey.id));
    await new Promise((resolve,reject)=>req.session.regenerate(err=>err?reject(err):resolve()));
    req.session.userId = user.id;
    req.session.csrfToken = crypto.randomBytes(32).toString('base64url');
    req.session.recoveryMode = false;
    res.json({ok:true,csrfToken:req.session.csrfToken});
  } catch (e) { res.status(401).json({error:'패스키 인증을 확인할 수 없습니다. 다시 시도해 주세요.'}); }
}));
app.post('/api/auth/logout', (req,res)=>{
  if (!req.session.userId) return res.status(401).json({error:'로그인이 필요합니다.'});
  if (!req.get('x-csrf-token') || req.get('x-csrf-token') !== req.session.csrfToken) return res.status(403).json({error:'보안 토큰이 만료되었습니다. 새로고침 후 다시 시도해 주세요.'});
  req.session.destroy(()=>{res.clearCookie('infotype.sid');res.json({ok:true});});
});

app.use('/api', csrfGuard, requireAuth);

app.get('/api/me', async (req,res)=>{
  const user=(await getUser(req.session.userId)); const count=(await db.prepare('SELECT count(*) c FROM passkeys WHERE user_id=?').get(user.id)).c;
  let phone=''; try { phone=decryptText(user.phone_enc); } catch {}
  res.json({id:user.id,phone:maskPhone(phone),created_at:user.created_at,passkeyCount:count,settings:userSettings(user),recoveryMode:Boolean(req.session.recoveryMode)});
});
app.get('/api/bootstrap', async (req,res)=>{
  const userId=req.session.userId; const user=(await getUser(userId)); const settings=userSettings(user); const today=todayKST();
  const tasks=(await db.prepare('SELECT * FROM tasks WHERE user_id=? ORDER BY due_date, CASE WHEN start_time IS NULL THEN 1 ELSE 0 END, start_time LIMIT 500').all(userId)).map(taskRow);
  const projects=(await db.prepare('SELECT * FROM projects WHERE user_id=? ORDER BY CASE status WHEN \'active\' THEN 0 ELSE 1 END, due_date').all(userId));
  const assessments=(await db.prepare('SELECT * FROM assessments WHERE user_id=? ORDER BY deadline').all(userId)).map(assessmentRow);
  const grades=(await db.prepare('SELECT * FROM grades WHERE user_id=? ORDER BY school_year DESC, semester DESC, subject').all(userId)).map(gradeRow);
  const files=(await db.prepare('SELECT * FROM files WHERE user_id=? ORDER BY created_at DESC LIMIT 200').all(userId)).map(toPublicFile);
  const timetable=(await db.prepare('SELECT * FROM timetable WHERE user_id=? ORDER BY weekday,period').all(userId));
  const recurringEvents=(await db.prepare('SELECT * FROM recurring_events WHERE user_id=? ORDER BY weekday,start_time').all(userId));
  const passkeys=(await getPasskeys(userId));
  const nextDay=new Date(`${today}T12:00:00+09:00`); nextDay.setDate(nextDay.getDate()+1);
  const tomorrow=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(nextDay);
  const tomorrowTasks=tasks.filter(t=>t.due_date===tomorrow && !t.completed);
  const todayTasks=tasks.filter(t=>t.due_date===today && !t.completed);
  const activeProjects=projects.filter(p=>p.status==='active');
  const progressAverage=assessments.length?Math.round(assessments.reduce((s,a)=>s+a.progress,0)/assessments.length):0;
  const tokens={google:!!(await getIntegration(userId,'google')),gmail:!!(await getIntegration(userId,'gmail')),icloudMail:!!(await getIntegration(userId,'icloud_mail')),kakao:!!(await getIntegration(userId,'kakao')),neis:!!(await getIntegration(userId,'neis')),appleCalendar:!!(await getIntegration(userId,'apple_calendar')),appleCalDav:!!(await getIntegration(userId,'apple_caldav'))};
  const projectLogsToday=(await db.prepare('SELECT DISTINCT project_id FROM project_logs WHERE user_id=? AND log_date=?').all(userId,today)).map(r=>r.project_id);
  res.json({today,tomorrow,settings,tasks,projects,assessments,grades,files,timetable,recurringEvents,passkeys,projectLogsToday,integrations:tokens,
    summary:{fileCount:(await db.prepare('SELECT count(*) c FROM files WHERE user_id=?').get(userId)).c,tomorrowCount:tomorrowTasks.length,todayCount:todayTasks.length,activeProjects:activeProjects.length,assessmentProgress:progressAverage,upcomingDeadlines:assessments.filter(a=>a.deadline>=today && a.status!=='submitted').length}});
});

// Tasks and time planning
app.get('/api/tasks',async (req,res)=>res.json((await db.prepare('SELECT * FROM tasks WHERE user_id=? ORDER BY due_date,start_time').all(req.session.userId)).map(taskRow)));
app.post('/api/tasks', async (req,res)=>{
  const b=req.body; if(!String(b.title||'').trim()) return res.status(400).json({error:'할 일 제목을 입력해 주세요.'});
  const dueDate=validDate(b.due_date)?b.due_date:todayKST();
  const id=uuid(); const duration=clampInt(b.duration_minutes,5,1440,30); const created=nowISO();
  (await db.prepare(`INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,completed,priority,project_id,assessment_id,created_at,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,req.session.userId,String(b.title).trim().slice(0,220),String(b.description||'').slice(0,5000),dueDate,
   /^([01]\d|2[0-3]):[0-5]\d$/.test(b.start_time||'')?b.start_time:null,duration,String(b.category||'개인').slice(0,40),Boolean(b.completed),
   ['low','normal','high'].includes(b.priority)?b.priority:'normal',b.project_id||null,b.assessment_id||null,created,created));
  res.status(201).json(taskRow((await db.prepare('SELECT * FROM tasks WHERE id=?').get(id))));
});
app.patch('/api/tasks/:id',async (req,res)=>{
  const old=(await ensureTaskAccess(req.session.userId,req.params.id)); if(!old)return res.status(404).json({error:'일정을 찾을 수 없습니다.'});
  const b=req.body; const allow=['title','description','due_date','start_time','duration_minutes','category','completed','priority','project_id','assessment_id'];
  const fields=[]; const values=[];
  for(const key of allow){if(!(key in b))continue; let v=b[key];
    if(key==='due_date'&&!validDate(v))return res.status(400).json({error:'날짜 형식이 올바르지 않습니다.'});
    if(key==='start_time'&&v!==null&&v!==''&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(v))return res.status(400).json({error:'시간 형식이 올바르지 않습니다.'});
    if(key==='duration_minutes')v=clampInt(v,5,1440,30); if(key==='completed')v=Boolean(v);
    if(key==='priority'&&!['low','normal','high'].includes(v))v='normal';
    if(key==='title')v=String(v||'').trim().slice(0,220); if(key==='description')v=String(v||'').slice(0,5000);
    fields.push(`${key}=?`);values.push(v);
  }
  if(!fields.length)return res.json(taskRow(old)); fields.push('updated_at=?');values.push(nowISO());values.push(old.id,req.session.userId);
  (await db.prepare(`UPDATE tasks SET ${fields.join(',')} WHERE id=? AND user_id=?`).run(...values));
  res.json(taskRow((await ensureTaskAccess(req.session.userId,old.id))));
});
app.delete('/api/tasks/:id',async (req,res)=>{const r=(await db.prepare('DELETE FROM tasks WHERE id=? AND user_id=?').run(req.params.id,req.session.userId));res.json({ok:r.changes>0});});
app.post('/api/tasks/schedule-fill',async (req,res)=>{
  const userId=req.session.userId; const date=validDate(req.body.date)?req.body.date:todayKST();
  const dayTasks=(await db.prepare('SELECT * FROM tasks WHERE user_id=? AND due_date=? ORDER BY start_time').all(userId,date));
  const occupied=[]; for(const t of dayTasks){if(!t.start_time)continue;const [h,m]=t.start_time.split(':').map(Number);occupied.push([h*60+m,h*60+m+Number(t.duration_minutes||30)]);}
  const dayDate=new Date(date+'T12:00:00Z');const weekday=(dayDate.getUTCDay()+6)%7+1; // Monday=1 … Sunday=7
  const weekdayIndex=dayDate.getUTCDay();
  const recurring=await db.prepare('SELECT * FROM recurring_events WHERE user_id=? AND weekday=?').all(userId,weekdayIndex);
  for(const event of recurring){const [sh,sm]=event.start_time.split(':').map(Number),[eh,em]=event.end_time.split(':').map(Number);occupied.push([sh*60+sm,eh*60+em]);}
  const lessons=await db.prepare('SELECT * FROM timetable WHERE user_id=? AND weekday=?').all(userId,weekdayIndex);
  for(const lesson of lessons){if(!lesson.start_time||!lesson.end_time)continue;const [sh,sm]=lesson.start_time.split(':').map(Number),[eh,em]=lesson.end_time.split(':').map(Number);if(eh*60+em>sh*60+sm)occupied.push([sh*60+sm,eh*60+em]);}
  try{const apple=await parseAppleCalendar(userId,date,date);for(const event of apple.events){if(!event.time)continue;const [sh,sm]=event.time.split(':').map(Number);const [eh,em]=(event.endTime&&event.endTime>event.time?event.endTime:event.time).split(':').map(Number);occupied.push([sh*60+sm,event.endTime&&event.endTime>event.time?eh*60+em:sh*60+sm+60]);}}catch(error){console.warn('[INFOtype Apple calendar scheduling]',error.message);}
  try{
    const privateCal=await getIntegration(userId,'apple_caldav');
    if(privateCal?.email){
      const opened=await openIcloudCalDav(privateCal.email,privateCal.password);
      const selectedUrls=new Set(privateCal.selectedCalendarUrls||[privateCal.calendarUrl].filter(Boolean));
      for(const calendar of opened.calendars){
        if(!selectedUrls.has(calendar.url))continue;
        const objects=await opened.client.fetchCalendarObjects({calendar});
        for(const object of objects||[]){
          if(!object?.data)continue;
          let parsed;try{parsed=ical.parseICS(object.data);}catch(error){continue;}
          for(const event of Object.values(parsed)){
            if(event.type!=='VEVENT'||!event.start)continue;
            const start=event.start instanceof Date?event.start:new Date(event.start);
            if(Number.isNaN(start.getTime())||calendarItemDate(event,start)!==date||calendarItemIsAllDay(event))continue;
            const time=calendarItemTime(event,start);if(!time)continue;
            const finish=event.end?(event.end instanceof Date?event.end:new Date(event.end)):new Date(start.getTime()+3600000);
            const endTime=calendarItemTime({datetype:'date-time'},finish);
            const [sh,sm]=time.split(':').map(Number),[eh,em]=endTime.split(':').map(Number);
            const startMinute=sh*60+sm,endMinute=eh*60+em;
            occupied.push([startMinute,endMinute>startMinute?endMinute:startMinute+60]);
          }
        }
      }
    }
  }catch(error){console.warn('[INFOtype private iCloud scheduling]',error.message);}
  occupied.sort((a,b)=>a[0]-b[0]);
  const free=[]; let cursor=7*60; const endDay=22*60;
  for(const [s,e] of occupied){if(s>cursor)free.push([cursor,s]);cursor=Math.max(cursor,e);}if(cursor<endDay)free.push([cursor,endDay]);
  let nextGap=0; const unscheduled=dayTasks.filter(t=>!t.start_time&&!t.completed).sort((a,b)=>({high:0,normal:1,low:2}[a.priority]??1)-({high:0,normal:1,low:2}[b.priority]??1));
  const updates=[];
  for(const t of unscheduled){const duration=Number(t.duration_minutes||30);let placed=null;
    while(nextGap<free.length){let [start,end]=free[nextGap];start=Math.ceil(start/5)*5;if(start+duration<=end){placed=start;free[nextGap][0]=start+duration;break;}nextGap++;}
    if(placed!==null){const time=`${String(Math.floor(placed/60)).padStart(2,'0')}:${String(placed%60).padStart(2,'0')}`;(await db.prepare('UPDATE tasks SET start_time=?,updated_at=? WHERE id=? AND user_id=?').run(time,nowISO(),t.id,userId));updates.push({id:t.id,start_time:time});}
  }
  res.json({ok:true,date,scheduled:updates.length,updates,notPlaced:unscheduled.length-updates.length,message:updates.length?`${updates.length}개 일정에 시간을 배정했습니다.`:'배정할 빈 일정이 없거나 빈 시간이 부족합니다.'});
});

// Projects and daily project journals
app.get('/api/projects',async (req,res)=>res.json((await db.prepare('SELECT * FROM projects WHERE user_id=? ORDER BY due_date').all(req.session.userId))));
app.post('/api/projects',async (req,res)=>{
  const b=req.body;if(!String(b.title||'').trim())return res.status(400).json({error:'프로젝트 이름을 입력해 주세요.'});
  const start=validDate(b.start_date)?b.start_date:todayKST(); const due=validDate(b.due_date)?b.due_date:null;const id=uuid(); const now=nowISO();
  (await db.prepare('INSERT INTO projects(id,user_id,title,description,start_date,due_date,progress,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .run(id,req.session.userId,String(b.title).trim().slice(0,220),String(b.description||'').slice(0,5000),start,due,clampInt(b.progress,0,100,0),['active','paused','done'].includes(b.status)?b.status:'active',now,now));
  res.status(201).json((await db.prepare('SELECT * FROM projects WHERE id=?').get(id)));
});
app.patch('/api/projects/:id',async (req,res)=>{
  const old=(await db.prepare('SELECT * FROM projects WHERE id=? AND user_id=?').get(req.params.id,req.session.userId));if(!old)return res.status(404).json({error:'프로젝트를 찾을 수 없습니다.'});
  const b=req.body, map={title:v=>String(v||'').trim().slice(0,220),description:v=>String(v||'').slice(0,5000),start_date:v=>validDate(v)?v:old.start_date,due_date:v=>v===''||v===null?null:(validDate(v)?v:old.due_date),progress:v=>clampInt(v,0,100,old.progress),status:v=>['active','paused','done'].includes(v)?v:old.status};
  const fields=[],vals=[];for(const [k,fn] of Object.entries(map))if(k in b){fields.push(`${k}=?`);vals.push(fn(b[k]));}
  if(!fields.length)return res.json(old);fields.push('updated_at=?');vals.push(nowISO(),old.id,req.session.userId);
  (await db.prepare(`UPDATE projects SET ${fields.join(',')} WHERE id=? AND user_id=?`).run(...vals));res.json((await db.prepare('SELECT * FROM projects WHERE id=?').get(old.id)));
});
app.delete('/api/projects/:id',async (req,res)=>{const r=(await db.prepare('DELETE FROM projects WHERE id=? AND user_id=?').run(req.params.id,req.session.userId));res.json({ok:r.changes>0});});
app.get('/api/projects/:id/logs',async (req,res)=>{
  const p=(await db.prepare('SELECT id FROM projects WHERE id=? AND user_id=?').get(req.params.id,req.session.userId));if(!p)return res.status(404).json({error:'프로젝트를 찾을 수 없습니다.'});
  res.json((await db.prepare('SELECT * FROM project_logs WHERE project_id=? AND user_id=? ORDER BY log_date DESC,created_at DESC').all(p.id,req.session.userId)));
});
app.post('/api/projects/:id/logs',async (req,res)=>{
  const p=(await db.prepare('SELECT * FROM projects WHERE id=? AND user_id=?').get(req.params.id,req.session.userId));if(!p)return res.status(404).json({error:'프로젝트를 찾을 수 없습니다.'});
  const note=String(req.body.note||'').trim();if(!note)return res.status(400).json({error:'오늘의 기록을 입력해 주세요.'});
  const date=validDate(req.body.log_date)?req.body.log_date:todayKST();const progress='progress' in req.body?clampInt(req.body.progress,0,100,p.progress):null;const id=uuid();
  (await db.prepare('INSERT INTO project_logs(id,project_id,user_id,log_date,note,progress,created_at) VALUES(?,?,?,?,?,?,?)').run(id,p.id,req.session.userId,date,note.slice(0,5000),progress,nowISO()));
  if(progress!==null)(await db.prepare('UPDATE projects SET progress=?,updated_at=? WHERE id=?').run(progress,nowISO(),p.id));
  res.status(201).json((await db.prepare('SELECT * FROM project_logs WHERE id=?').get(id)));
});

// Assessments and school grades
app.get('/api/assessments',async (req,res)=>res.json((await db.prepare('SELECT * FROM assessments WHERE user_id=? ORDER BY deadline').all(req.session.userId)).map(assessmentRow)));
app.post('/api/assessments',async (req,res)=>{
  const b=req.body;if(!String(b.title||'').trim()||!String(b.subject||'').trim())return res.status(400).json({error:'수행평가 제목과 과목을 입력해 주세요.'});
  if(b.deadline&&!validDate(b.deadline))return res.status(400).json({error:'마감일 형식이 올바르지 않습니다.'});
  const id=uuid(),now=nowISO();const y=clampInt(b.school_year,1,12,3),semester=clampInt(b.semester,1,2,1),weight=Math.max(0,Math.min(100,Number(b.weight)||0));
  (await db.prepare(`INSERT INTO assessments(id,user_id,title,subject,school_year,semester,deadline,weight,progress,status,score,report_required,submitted_at,created_at,updated_at)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id,req.session.userId,String(b.title).trim().slice(0,220),String(b.subject).trim().slice(0,80),y,semester,b.deadline||null,weight,clampInt(b.progress,0,100,0),'in_progress',b.score===''||b.score==null?null:Math.max(0,Math.min(100,Number(b.score))),Boolean(b.report_required),null,now,now));
  res.status(201).json(assessmentRow((await db.prepare('SELECT * FROM assessments WHERE id=?').get(id))));
});
app.patch('/api/assessments/:id',async (req,res)=>{
  const old=(await db.prepare('SELECT * FROM assessments WHERE id=? AND user_id=?').get(req.params.id,req.session.userId));if(!old)return res.status(404).json({error:'수행평가를 찾을 수 없습니다.'});
  const b=req.body,fields=[],vals=[];const allowed={title:v=>String(v||'').trim().slice(0,220),subject:v=>String(v||'').trim().slice(0,80),school_year:v=>clampInt(v,1,12,old.school_year),semester:v=>clampInt(v,1,2,old.semester),deadline:v=>v===''||v===null?null:(validDate(v)?v:old.deadline),weight:v=>Math.max(0,Math.min(100,Number(v)||0)),progress:v=>clampInt(v,0,100,old.progress),status:v=>['in_progress','submitted'].includes(v)?v:old.status,score:v=>v===''||v===null?null:Math.max(0,Math.min(100,Number(v)||0)),report_required:v=>Boolean(v)};
  for(const [k,fn] of Object.entries(allowed))if(k in b){fields.push(`${k}=?`);vals.push(fn(b[k]));}
  if(b.status==='submitted'){fields.push('submitted_at=?');vals.push(nowISO());}
  if(fields.length){fields.push('updated_at=?');vals.push(nowISO(),old.id,req.session.userId);(await db.prepare(`UPDATE assessments SET ${fields.join(',')} WHERE id=? AND user_id=?`).run(...vals));}
  res.json(assessmentRow((await db.prepare('SELECT * FROM assessments WHERE id=?').get(old.id))));
});
app.delete('/api/assessments/:id',async (req,res)=>{const r=(await db.prepare('DELETE FROM assessments WHERE id=? AND user_id=?').run(req.params.id,req.session.userId));res.json({ok:r.changes>0});});
app.get('/api/grades',async (req,res)=>res.json((await db.prepare('SELECT * FROM grades WHERE user_id=? ORDER BY school_year DESC,semester DESC,subject').all(req.session.userId)).map(gradeRow)));
app.post('/api/grades',async (req,res)=>{
  const b=req.body;if(!String(b.subject||'').trim())return res.status(400).json({error:'과목명을 입력해 주세요.'});
  const ww=Number(b.written_weight??50),pw=Number(b.performance_weight??50);if(ww<0||pw<0||Math.abs(ww+pw-100)>0.01)return res.status(400).json({error:'필기와 수행 반영 비율 합계는 100%여야 합니다.'});
  for(const x of [b.written_score,b.performance_score])if(Number(x)<0||Number(x)>100)return res.status(400).json({error:'점수는 0~100 사이여야 합니다.'});
  const id=uuid(),now=nowISO(),subject=String(b.subject).trim().slice(0,80),year=clampInt(b.school_year,1,12,3),sem=clampInt(b.semester,1,2,1);
  (await db.prepare(`INSERT INTO grades(id,user_id,subject,school_year,semester,written_score,performance_score,written_weight,performance_weight,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,subject,school_year,semester) DO UPDATE SET written_score=excluded.written_score,performance_score=excluded.performance_score,written_weight=excluded.written_weight,performance_weight=excluded.performance_weight,updated_at=excluded.updated_at`)
    .run(id,req.session.userId,subject,year,sem,Math.max(0,Math.min(100,Number(b.written_score)||0)),Math.max(0,Math.min(100,Number(b.performance_score)||0)),ww,pw,now,now));
  const row=(await db.prepare('SELECT * FROM grades WHERE user_id=? AND subject=? AND school_year=? AND semester=?').get(req.session.userId,subject,year,sem));res.status(201).json(gradeRow(row));
});
app.delete('/api/grades/:id',async (req,res)=>{const r=(await db.prepare('DELETE FROM grades WHERE id=? AND user_id=?').run(req.params.id,req.session.userId));res.json({ok:r.changes>0});});

// File storage and previews
app.get('/api/files',async (req,res)=>res.json((await db.prepare('SELECT * FROM files WHERE user_id=? ORDER BY created_at DESC').all(req.session.userId)).map(toPublicFile)));
app.post('/api/files',upload.array('files',20),async (req,res)=>{
  const userId=req.session.userId;const projectId=req.body.project_id||null,assessmentId=req.body.assessment_id||null;
  if(projectId&&!(await db.prepare('SELECT id FROM projects WHERE id=? AND user_id=?').get(projectId,userId))){for(const f of req.files||[])if(f.path)fs.promises.unlink(f.path).catch(()=>{});return res.status(400).json({error:'프로젝트 연결 정보가 올바르지 않습니다.'});}
  if(assessmentId&&!(await db.prepare('SELECT id FROM assessments WHERE id=? AND user_id=?').get(assessmentId,userId))){for(const f of req.files||[])if(f.path)fs.promises.unlink(f.path).catch(()=>{});return res.status(400).json({error:'수행평가 연결 정보가 올바르지 않습니다.'});}
  const records=[];
  const driveWarnings=[];
  for(const f of req.files||[]){
    const buffer=Buffer.isBuffer(f.buffer)?f.buffer:await fs.promises.readFile(f.path);
    const record=await fileRecord(userId,{buffer,originalname:f.originalname,mimetype:f.mimetype,size:f.size},{original_name:f.originalname,project_id:projectId,assessment_id:assessmentId});
    const mirror=await mirrorFileToDrive(userId,record,buffer);if(mirror.error)driveWarnings.push({name:record.original_name,message:mirror.error});
    records.push(toPublicFile(record));
  }
  res.status(201).json({files:records,driveWarnings});
});
app.get('/api/files/:id/content',async (req,res)=>{
  const f=(await db.prepare('SELECT * FROM files WHERE id=? AND user_id=?').get(req.params.id,req.session.userId));if(!f)return res.status(404).json({error:'파일을 찾을 수 없습니다.'});
  const objectPath=f.storage_path||f.stored_name;const stored=await downloadStorageObject(objectPath);if(!stored)return res.status(404).json({error:'저장된 파일을 찾을 수 없습니다.'});
  const ext=path.extname(f.original_name).toLowerCase();const textExt=['.py','.js','.ts','.tsx','.jsx','.html','.css','.json','.md','.txt','.c','.cpp','.h','.java','.ino','.scad','.xml','.yaml','.yml','.csv','.sql','.sh'];
  let type=f.mime_type||stored.contentType||'application/octet-stream';if(textExt.includes(ext))type='text/plain; charset=utf-8';
  if(ext==='.svg')type='text/plain; charset=utf-8';
  const inline=/^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|text\/plain)/i.test(type)&&ext!=='.svg';
  res.setHeader('Content-Type',type);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','private, no-store');
  res.setHeader('Content-Disposition',`${inline?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(f.original_name)}`);res.send(stored.buffer);
});
app.delete('/api/files/:id',async (req,res)=>{
  const f=(await db.prepare('SELECT * FROM files WHERE id=? AND user_id=?').get(req.params.id,req.session.userId));if(!f)return res.status(404).json({error:'파일을 찾을 수 없습니다.'});
  await deleteStorageObject(f.storage_path||f.stored_name);(await db.prepare('DELETE FROM files WHERE id=? AND user_id=?').run(f.id,req.session.userId));res.json({ok:true});
});

// User preferences, school settings, local timetable
app.patch('/api/settings',async (req,res)=>{
  const user=(await getUser(req.session.userId));const current=userSettings(user);const allowed=['displayName','schoolName','schoolLevel','schoolOfficeCode','schoolCode','schoolGrade','schoolClass','dailyKakao','dailyKakaoTime','defaultSchoolYear','defaultSemester'];
  for(const k of allowed)if(k in req.body){
    if(k==='dailyKakao')current[k]=Boolean(req.body[k]);
    else if(k==='schoolLevel')current[k]=['els','mis','his'].includes(req.body[k])?req.body[k]:'mis';
    else if(k==='schoolGrade')current[k]=String(req.body[k]).slice(0,2);
    else if(k==='schoolClass')current[k]=String(req.body[k]).slice(0,10);
    else if(k==='dailyKakaoTime')current[k]=/^([01]\d|2[0-3]):[0-5]\d$/.test(req.body[k])?req.body[k]:'20:00';
    else if(k==='defaultSchoolYear')current[k]=clampInt(req.body[k],1,12,3);
    else if(k==='defaultSemester')current[k]=clampInt(req.body[k],1,2,1);
    else current[k]=String(req.body[k]||'').slice(0,160);
  }
  (await db.prepare('UPDATE users SET settings_json=? WHERE id=?').run(JSON.stringify(current),user.id));res.json({ok:true,settings:current});
});
app.post('/api/settings/neis',async (req,res)=>{
  const b=req.body; const current=userSettings((await getUser(req.session.userId)));
  const allowed=['schoolLevel','schoolOfficeCode','schoolCode','schoolGrade','schoolClass','schoolName'];
  for(const k of allowed)if(k in b)current[k]=String(b[k]||'').trim().slice(0,160);
  current.schoolLevel=['els','mis','his'].includes(current.schoolLevel)?current.schoolLevel:'mis';
  (await db.prepare('UPDATE users SET settings_json=? WHERE id=?').run(JSON.stringify(current),req.session.userId));
  if(b.apiKey)(await saveIntegration(req.session.userId,'neis',{apiKey:String(b.apiKey).trim()}));
  res.json({ok:true,settings:current,apiKeySaved:Boolean(b.apiKey||(await getIntegration(req.session.userId,'neis'))?.apiKey)});
});
app.get('/api/weekly-schedule',async (req,res)=>{
  const from=validDate(req.query.from)?req.query.from:todayKST();
  const to=validDate(req.query.to)?req.query.to:from;
  if(to<from||((new Date(to+'T12:00:00Z')-new Date(from+'T12:00:00Z'))/86400000)>45)return res.status(400).json({error:'조회 기간을 확인해 주세요.'});
  res.json(await db.prepare('SELECT * FROM weekly_schedule_entries WHERE user_id=? AND date>=? AND date<=? ORDER BY date,start_time').all(req.session.userId,from,to));
});
app.post('/api/weekly-schedule',async(req,res)=>{
  const b=req.body||{},title=String(b.title||'').trim(),date=String(b.date||''),start=String(b.start_time||''),end=String(b.end_time||'');
  if(!validDate(date)||!title)return res.status(400).json({error:'날짜와 일정 이름을 입력해 주세요.'});
  if((start&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(start))||(end&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(end))||(start&&end&&start>=end))return res.status(400).json({error:'시작·종료 시간을 확인해 주세요.'});
  const id=uuid(),now=nowISO(),category=['학원','학교','개인','이동','기타'].includes(b.category)?b.category:'개인';
  await db.prepare('INSERT INTO weekly_schedule_entries(id,user_id,date,title,category,start_time,end_time,location,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id,req.session.userId,date,title.slice(0,180),category,start,end,String(b.location||'').slice(0,180),now,now);
  res.status(201).json(await db.prepare('SELECT * FROM weekly_schedule_entries WHERE id=? AND user_id=?').get(id,req.session.userId));
});
app.patch('/api/weekly-schedule/:id',async(req,res)=>{
  const old=await db.prepare('SELECT * FROM weekly_schedule_entries WHERE id=? AND user_id=?').get(req.params.id,req.session.userId);
  if(!old)return res.status(404).json({error:'주간 일정이 없어요.'});
  const b=req.body||{},date=String(b.date||old.date),title=String(b.title??old.title).trim(),start=String(b.start_time??old.start_time),end=String(b.end_time??old.end_time);
  if(!validDate(date)||!title)return res.status(400).json({error:'날짜와 일정 이름을 확인해 주세요.'});
  if((start&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(start))||(end&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(end))||(start&&end&&start>=end))return res.status(400).json({error:'시작·종료 시간을 확인해 주세요.'});
  const category=['학원','학교','개인','이동','기타'].includes(b.category)?b.category:old.category;
  await db.prepare('UPDATE weekly_schedule_entries SET date=?,title=?,category=?,start_time=?,end_time=?,location=?,updated_at=? WHERE id=? AND user_id=?')
    .run(date,title.slice(0,180),category,start,end,String(b.location??old.location??'').slice(0,180),nowISO(),req.params.id,req.session.userId);
  res.json(await db.prepare('SELECT * FROM weekly_schedule_entries WHERE id=? AND user_id=?').get(req.params.id,req.session.userId));
});
app.delete('/api/weekly-schedule/:id',async(req,res)=>{
  const result=await db.prepare('DELETE FROM weekly_schedule_entries WHERE id=? AND user_id=?').run(req.params.id,req.session.userId);
  res.json({ok:result.changes>0});
});
app.get('/api/recurring-events',async (req,res)=>res.json(await db.prepare('SELECT * FROM recurring_events WHERE user_id=? ORDER BY weekday,start_time').all(req.session.userId)));
app.post('/api/recurring-events',async (req,res)=>{
  const b=req.body;const title=String(b.title||'').trim();
  if(!title)return res.status(400).json({error:'일정 이름을 입력해 주세요.'});
  const weekday=clampInt(b.weekday,0,6,1),start=String(b.start_time||''),end=String(b.end_time||'');
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(start)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(end)||start>=end)return res.status(400).json({error:'시작·종료 시간을 확인해 주세요.'});
  const id=uuid(),now=nowISO();
  await db.prepare('INSERT INTO recurring_events(id,user_id,title,category,weekday,start_time,end_time,location,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(id,req.session.userId,title.slice(0,180),['학원','학교','개인','이동','기타'].includes(b.category)?b.category:'학원',weekday,start,end,String(b.location||'').slice(0,180),now,now);
  res.status(201).json(await db.prepare('SELECT * FROM recurring_events WHERE id=? AND user_id=?').get(id,req.session.userId));
});
app.delete('/api/recurring-events/:id',async (req,res)=>{
  const result=await db.prepare('DELETE FROM recurring_events WHERE id=? AND user_id=?').run(req.params.id,req.session.userId);
  res.json({ok:result.changes>0});
});
app.get('/api/timetable',async (req,res)=>res.json((await db.prepare('SELECT * FROM timetable WHERE user_id=? ORDER BY weekday,period').all(req.session.userId))));
app.post('/api/timetable',async (req,res)=>{
  const b=req.body;if(!String(b.subject||'').trim())return res.status(400).json({error:'과목명을 입력해 주세요.'});
  const weekday=clampInt(b.weekday,0,6,1),period=clampInt(b.period,1,12,1);const id=uuid();
  (await db.prepare(`INSERT INTO timetable(id,user_id,weekday,period,subject,start_time,end_time,room) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(user_id,weekday,period) DO UPDATE SET subject=excluded.subject,start_time=excluded.start_time,end_time=excluded.end_time,room=excluded.room`)
    .run(id,req.session.userId,weekday,period,String(b.subject).trim().slice(0,80),b.start_time||null,b.end_time||null,String(b.room||'').slice(0,80)));
  res.json((await db.prepare('SELECT * FROM timetable WHERE user_id=? AND weekday=? AND period=?').get(req.session.userId,weekday,period)));
});
app.delete('/api/timetable/:id',async (req,res)=>{const r=(await db.prepare('DELETE FROM timetable WHERE id=? AND user_id=?').run(req.params.id,req.session.userId));res.json({ok:r.changes>0});});
async function fetchNeis(userId, kind, date) {
  const user=(await getUser(userId)), settings=userSettings(user), token=(await getIntegration(userId,'neis'));const apiKey=process.env.NEIS_API_KEY||token?.apiKey;
  if(!apiKey||!settings.schoolOfficeCode||!settings.schoolCode)throw Object.assign(new Error('NEIS 인증키와 교육청 코드·학교 코드 설정이 필요합니다.'),{status:400});
  const endpoint=kind==='meal'?'mealServiceDietInfo':`${settings.schoolLevel||'mis'}Timetable`;
  const url=new URL(`https://open.neis.go.kr/hub/${endpoint}`);url.searchParams.set('KEY',apiKey);url.searchParams.set('Type','json');url.searchParams.set('pIndex','1');url.searchParams.set('pSize','100');url.searchParams.set('ATPT_OFCDC_SC_CODE',settings.schoolOfficeCode);url.searchParams.set('SD_SCHUL_CODE',settings.schoolCode);
  if(kind==='meal'){url.searchParams.set('MLSV_YMD',date.replaceAll('-',''));url.searchParams.set('MMEAL_SC_CODE','2');}
  else {
    if(!settings.schoolGrade||!settings.schoolClass) throw Object.assign(new Error('시간표를 정확히 조회하려면 학교 설정에서 학년과 반을 입력해 주세요.'),{status:400});
    url.searchParams.set('ALL_TI_YMD',date.replaceAll('-',''));url.searchParams.set('GRADE',settings.schoolGrade);url.searchParams.set('CLASS_NM',settings.schoolClass);
  }
  const response=await fetch(url);if(!response.ok)throw Object.assign(new Error(`NEIS 응답 오류 (${response.status})`),{status:502});const data=await response.json();
  const key=kind==='meal'?'mealServiceDietInfo':`${settings.schoolLevel||'mis'}Timetable`;const rows=data?.[key]?.[1]?.row||[];
  if(rows.length===0&&data?.RESULT?.MESSAGE)return { rows:[],message:data.RESULT.MESSAGE };
  return {rows:rows.map(r=>kind==='meal'?{menu:String(r.DDISH_NM||'').replace(/<br\s*\/?\s*>/gi,'\n'),calories:r.CAL_INFO||'',allergens:r.DDISH_NM?.match(/\([^)]*\)/g)||[],date:r.MLSV_YMD}:{period:Number(r.PERIO)||0,subject:r.ITRT_CNTNT||'',date:r.ALL_TI_YMD,grade:r.GRADE,className:r.CLASS_NM,weekday:r.ALL_TI_YO})};
}
app.get('/api/school/timetable',asyncRoute(async(req,res)=>{const date=validDate(req.query.date)?req.query.date:todayKST();res.json(await fetchNeis(req.session.userId,'timetable',date));}));
app.get('/api/school/week',asyncRoute(async(req,res)=>{
  const from=validDate(req.query.from)?req.query.from:todayKST();
  const start=new Date(from+'T12:00:00Z');
  const days=await Promise.all(Array.from({length:7},async(_,i)=>{
    const d=new Date(start);d.setUTCDate(d.getUTCDate()+i);const date=d.toISOString().slice(0,10);
    if(d.getUTCDay()===0||d.getUTCDay()===6)return {date,rows:[],message:'주말'};
    try{return {date,...await fetchNeis(req.session.userId,'timetable',date)};}
    catch(error){if(error.status===400)throw error;return {date,rows:[],message:'시간표를 불러오지 못했어요.'};}
  }));
  res.json({from,days});
}));
app.get('/api/school/meal',asyncRoute(async(req,res)=>{const date=validDate(req.query.date)?req.query.date:todayKST();res.json(await fetchNeis(req.session.userId,'meal',date));}));

// Calendar ICS import/export + subscribe feed for Apple Calendar
app.get('/api/calendar/export.ics',async (req,res)=>{
  const from=validDate(req.query.from)?req.query.from:'2000-01-01';const to=validDate(req.query.to)?req.query.to:'2099-12-31';const events=(await buildCalendarEvents(req.session.userId,from,to));
  res.setHeader('Content-Type','text/calendar; charset=utf-8');res.setHeader('Content-Disposition','attachment; filename="infotype-calendar.ics"');res.send(makeICS(events));
});
app.get('/api/calendar/feed-token',async (req,res)=>{const user=(await getUser(req.session.userId));res.json({url:`${BASE_URL}/calendar/feed/${user.calendar_token}.ics`,token:user.calendar_token});});
app.post('/api/calendar/feed-token/rotate',async (req,res)=>{const token=crypto.randomBytes(32).toString('base64url');(await db.prepare('UPDATE users SET calendar_token=? WHERE id=?').run(token,req.session.userId));res.json({url:`${BASE_URL}/calendar/feed/${token}.ics`,token});});
app.get('/calendar/feed/:token.ics',async (req,res)=>{
  const user=(await db.prepare('SELECT id FROM users WHERE calendar_token=?').get(req.params.token));if(!user)return res.status(404).send('Not found');
  res.setHeader('Content-Type','text/calendar; charset=utf-8');res.setHeader('Cache-Control','private, max-age=300');res.send(makeICS((await buildCalendarEvents(user.id,'2000-01-01','2099-12-31'))));
});

async function openIcloudCalDav(email,password) {
  const client = await createDAVClient({serverUrl:'https://caldav.icloud.com',credentials:{username:email,password},authMethod:'Basic',defaultAccountType:'caldav'});
  const calendars = await client.fetchCalendars();
  return {client,calendars};
}
app.post('/api/calendar/icloud/connect',asyncRoute(async(req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase();
  const password=String(req.body.appPassword||'').replace(/[\s-]/g,'');
  if(!email||password.length<8)return res.status(400).json({error:'iCloud 이메일과 앱 전용 암호를 확인해 주세요.'});
  let opened;
  try { opened=await openIcloudCalDav(email,password); } catch(e) { return res.status(400).json({error:'iCloud 연결 실패. Apple 앱 전용 암호를 확인해 주세요.'}); }
  if(!opened.calendars.length)return res.status(400).json({error:'iCloud 캘린더를 찾을 수 없어요.'});
  const old=await getIntegration(req.session.userId,'apple_caldav');
  const calendars=opened.calendars.map(c=>({url:c.url,name:c.displayName||c.displayname||'iCloud 캘린더'}));
  const previous=(old?.selectedCalendarUrls||[old?.calendarUrl].filter(Boolean)).filter(url=>calendars.some(c=>c.url===url));
  const selected=calendars.filter(c=>previous.includes(c.url));if(!selected.length)selected.push(...calendars);
  await saveIntegration(req.session.userId,'apple_caldav',{...old,email,password,calendarUrl:selected[0].url,calendarName:selected[0].name,selectedCalendarUrls:selected.map(c=>c.url)});
  res.json({ok:true,calendar:selected,calendars});
}));
app.get('/api/calendar/icloud/calendars',asyncRoute(async(req,res)=>{
  const saved=await getIntegration(req.session.userId,'apple_caldav');
  if(!saved?.email)return res.status(400).json({error:'iCloud 캘린더를 먼저 연결해 주세요.'});
  const opened=await openIcloudCalDav(saved.email,saved.password);
  const selected=new Set(saved.selectedCalendarUrls||[saved.calendarUrl].filter(Boolean));
  const palette=['#3478f6','#e05252','#25a56a','#a15de0','#e89b24','#159eae','#d84f9b','#718096'];
  res.json({calendars:opened.calendars.map((c,i)=>({url:c.url,name:c.displayName||c.displayname||'iCloud 캘린더',color:palette[i%palette.length]})),selected:[...selected]});
}));
app.get('/api/calendar/icloud/events',asyncRoute(async(req,res)=>{
  const saved=await getIntegration(req.session.userId,'apple_caldav');
  if(!saved?.email)return res.json({connected:false,events:[]});
  const from=validDate(req.query.from)?req.query.from:todayKST(),to=validDate(req.query.to)?req.query.to:datePlusDays(from,45);
  if(to<from)return res.status(400).json({error:'날짜 범위가 올바르지 않습니다.'});
  const opened=await openIcloudCalDav(saved.email,saved.password);
  const selected=new Set(saved.selectedCalendarUrls||[saved.calendarUrl].filter(Boolean));
  const palette=['#3478f6','#e05252','#25a56a','#a15de0','#e89b24','#159eae','#d84f9b','#718096'];
  const events=[];
  for(let ci=0;ci<opened.calendars.length;ci++){
    const calendar=opened.calendars[ci];if(!selected.has(calendar.url))continue;
    let objects=[];try{objects=await opened.client.fetchCalendarObjects({calendar});}catch(e){continue;}
    const color=palette[ci%palette.length],calendarName=calendar.displayName||calendar.displayname||'iCloud 캘린더';
    for(const object of objects||[]){
      if(!object?.data)continue;let parsed;try{parsed=ical.parseICS(object.data);}catch(e){continue;}
      for(const item of Object.values(parsed)){
        if(item.type!=='VEVENT'||!item.start||!item.summary)continue;
        const start=item.start instanceof Date?item.start:new Date(item.start);if(Number.isNaN(start.getTime()))continue;
        const date=calendarItemDate(item,start);if(date<from||date>to)continue;
        events.push({uid:String(item.uid||item.id||date+'-'+item.summary).slice(0,500),title:String(item.summary).slice(0,220),date,time:calendarItemTime(item,start),calendarName,color,type:'icloud'});
      }
    }
  }
  res.json({connected:true,events});
}));
function taskIcsEscape(value) {
  return String(value||'').replace(/\\/g,'\\\\').replace(/\r?\n/g,'\\n').replace(/,/g,'\\,').replace(/;/g,'\\;');
}
function taskDateParts(date) { return String(date||'').replace(/-/g,''); }
function taskIcsDateTime(date,time) { return taskDateParts(date)+'T'+String(time||'09:00').replace(':','')+'00'; }
function taskIcsUtcNow() { return new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}/,''); }
function taskIcsEscapeLines(data) {
  return String(data||'').split(/\r?\n/).flatMap(line=>{
    const out=[];let rest=line;
    while(rest.length>73){out.push(rest.slice(0,73));rest=' '+rest.slice(73);}
    out.push(rest);return out;
  }).join('\r\n');
}
function makeTaskIcs(task,uid) {
  const allDay=!task.start_time;
  const start=allDay?'DTSTART;VALUE=DATE:'+taskDateParts(task.due_date):'DTSTART;TZID=Asia/Seoul:'+taskIcsDateTime(task.due_date,task.start_time);
  const mins=Math.max(5,Math.min(1440,Number(task.duration_minutes)||30));
  let endLine;
  if(allDay){const d=new Date(task.due_date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);endLine='DTEND;VALUE=DATE:'+d.toISOString().slice(0,10).replace(/-/g,'');}
  else {const parts=String(task.start_time).split(':').map(Number);const total=parts[0]*60+parts[1]+mins;const d=new Date(task.due_date+'T12:00:00Z');if(total>=1440)d.setUTCDate(d.getUTCDate()+Math.floor(total/1440));const date=total>=1440?d.toISOString().slice(0,10):task.due_date;const hh=String(Math.floor((total%1440)/60)).padStart(2,'0'),mm=String(total%60).padStart(2,'0');endLine='DTEND;TZID=Asia/Seoul:'+taskIcsDateTime(date,hh+':'+mm);}
  return taskIcsEscapeLines(['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//INFOtype//Personal Workspace//KO','CALSCALE:GREGORIAN','BEGIN:VEVENT','UID:'+uid,'DTSTAMP:'+taskIcsUtcNow(),start,endLine,'SUMMARY:'+taskIcsEscape(task.title),'DESCRIPTION:'+taskIcsEscape(task.description||''),'STATUS:CONFIRMED','END:VEVENT','END:VCALENDAR',''].join('\r\n'));
}
function patchTaskIcs(original,task) {
  const unfolded=String(original||'').replace(/\r?\n[ \t]/g,'');
  const start=unfolded.indexOf('BEGIN:VEVENT'),end=unfolded.indexOf('END:VEVENT',start);
  if(start<0||end<0)return makeTaskIcs(task,'infotype-rebuilt-'+crypto.randomUUID()+'@infotype.app');
  let event=unfolded.slice(start,end);
  const allDay=!task.start_time,startLine=allDay?'DTSTART;VALUE=DATE:'+taskDateParts(task.due_date):'DTSTART;TZID=Asia/Seoul:'+taskIcsDateTime(task.due_date,task.start_time);
  const mins=Math.max(5,Math.min(1440,Number(task.duration_minutes)||30));
  let endLine;
  if(allDay){const d=new Date(task.due_date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);endLine='DTEND;VALUE=DATE:'+d.toISOString().slice(0,10).replace(/-/g,'');}
  else {const parts=String(task.start_time).split(':').map(Number),total=parts[0]*60+parts[1]+mins,d=new Date(task.due_date+'T12:00:00Z');if(total>=1440)d.setUTCDate(d.getUTCDate()+Math.floor(total/1440));const date=total>=1440?d.toISOString().slice(0,10):task.due_date;const hh=String(Math.floor((total%1440)/60)).padStart(2,'0'),mm=String(total%60).padStart(2,'0');endLine='DTEND;TZID=Asia/Seoul:'+taskIcsDateTime(date,hh+':'+mm);}
  const set=(src,name,value)=>{const re=new RegExp('^'+name+'(?:;[^:]*)?:.*','gm');return re.test(src)?src.replace(re,value):src+'\r\n'+value;};
  event=set(event,'SUMMARY','SUMMARY:'+taskIcsEscape(task.title));
  event=set(event,'DESCRIPTION','DESCRIPTION:'+taskIcsEscape(task.description||''));
  event=set(event,'DTSTART',startLine);event=set(event,'DTEND',endLine);
  return taskIcsEscapeLines(unfolded.slice(0,start)+event+unfolded.slice(end));
}
function taskSyncShape(task) {
  return {title:String(task.title||''),description:String(task.description||''),date:String(task.due_date||''),time:task.start_time?String(task.start_time).slice(0,5):'',duration:Number(task.duration_minutes)||(!task.start_time?1440:30)};
}
function remoteSyncShape(item) {
  const start=item.start instanceof Date?item.start:new Date(item.start),end=item.end?(item.end instanceof Date?item.end:new Date(item.end)):null;
  const allDay=calendarItemIsAllDay(item),date=calendarItemDate(item,start),time=allDay?'':calendarItemTime(item,start);
  const duration=allDay?1440:end&&!Number.isNaN(end.getTime())?Math.max(5,Math.min(1440,Math.round((end-start)/60000))):30;
  return {title:String(item.summary||''),description:String(item.description||''),date,time,duration};
}
function sameSyncShape(a,b) { return !!a&&!!b&&JSON.stringify(a)===JSON.stringify(b); }
app.post('/api/calendar/icloud/sync',asyncRoute(async(req,res)=>{
  const userId=req.session.userId,saved=await getIntegration(userId,'apple_caldav');
  if(!saved?.email)return res.status(400).json({error:'비공개 iCloud 캘린더를 먼저 연결해 주세요.'});
  let opened;try{opened=await openIcloudCalDav(saved.email,saved.password);}catch(e){return res.status(502).json({error:'iCloud에 연결하지 못했어요. 앱 전용 암호나 네트워크를 확인해 주세요.'});}
  const selectedUrls=new Set(saved.selectedCalendarUrls||[saved.calendarUrl].filter(Boolean));
  if(!selectedUrls.size)return res.status(400).json({error:'캘린더 선택에서 하나 이상 선택해 주세요.'});
  const uidToTaskId={...(saved.uidToTaskId||{})},snapshots={...(saved.syncSnapshots||{})};
  let imported=0,updated=0,exported=0,skipped=0,calendarsProcessed=0;
  const taskById=new Map();
  const taskRows=await db.prepare('SELECT * FROM tasks WHERE user_id=? AND due_date IS NOT NULL ORDER BY due_date,start_time').all(userId);
  for(const row of taskRows)taskById.set(row.id,taskRow(row));
  const remoteByCalendar=new Map();
  for(const calendar of opened.calendars){
    if(!selectedUrls.has(calendar.url))continue;
    calendarsProcessed++;
    let objects;try{objects=await opened.client.fetchCalendarObjects({calendar});}catch(e){skipped++;continue;}
    const byUid=new Map();
    for(const object of objects||[]){
      if(!object?.data)continue;let parsed;try{parsed=ical.parseICS(object.data);}catch(e){skipped++;continue;}
      for(const item of Object.values(parsed)){
        if(item.type!=='VEVENT'||!item.start||!item.uid)continue;
        const uid=String(item.uid),mapKey=calendar.url+'|'+uid;byUid.set(uid,{object,item,mapKey});
        let taskId=uidToTaskId[mapKey];
        const remote=remoteSyncShape(item);
        if(!taskId && uid.startsWith('infotype-task-') && uid.endsWith('@infotype.app')){
          const candidate=uid.slice('infotype-task-'.length,-'@infotype.app'.length);
          if(taskById.has(candidate)){taskId=candidate;uidToTaskId[mapKey]=candidate;snapshots[mapKey]=taskSyncShape(taskById.get(candidate));}
        }
        if(!taskId){
          const taskIdNew=uuid(),now=nowISO();
          await db.prepare('INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,completed,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(taskIdNew,userId,remote.title,remote.description,remote.date,remote.time||null,remote.duration,'iCloud 캘린더 · '+String(calendar.displayName||calendar.displayname||'일정').slice(0,60),false,'normal',now,now);
          const created={id:taskIdNew,user_id:userId,title:remote.title,description:remote.description,due_date:remote.date,start_time:remote.time||null,duration_minutes:remote.duration,category:'iCloud 캘린더 · '+String(calendar.displayName||calendar.displayname||'일정').slice(0,60),completed:false,priority:'normal',updated_at:now};
          taskById.set(taskIdNew,created);uidToTaskId[mapKey]=taskIdNew;snapshots[mapKey]=remote;imported++;continue;
        }
        const task=taskById.get(taskId);
        if(!task){delete uidToTaskId[mapKey];delete snapshots[mapKey];continue;}
        const local=taskSyncShape(task),baseline=snapshots[mapKey];
        if(!baseline){
          const localChangedSinceLastSync=!!saved.lastSyncAt&&!!task.updated_at&&Date.parse(task.updated_at)>Date.parse(saved.lastSyncAt);
          if(localChangedSinceLastSync){
            const response=await opened.client.updateCalendarObject({calendarObject:{...object,data:patchTaskIcs(object.data,task)}});
            if(response&&response.ok===false)throw Object.assign(new Error('iCloud 일정 수정이 거부되었습니다.'),{status:502});
            snapshots[mapKey]=local;exported++;
          }else{
            await db.prepare('UPDATE tasks SET title=?,description=?,due_date=?,start_time=?,duration_minutes=?,updated_at=? WHERE id=? AND user_id=?').run(remote.title,remote.description,remote.date,remote.time||null,remote.duration,nowISO(),task.id,userId);
            taskById.set(task.id,{...task,title:remote.title,description:remote.description,due_date:remote.date,start_time:remote.time||null,duration_minutes:remote.duration});snapshots[mapKey]=remote;updated++;
          }
        }else{
          const localChanged=!sameSyncShape(local,baseline),remoteChanged=!sameSyncShape(remote,baseline);
          if(remoteChanged){
            await db.prepare('UPDATE tasks SET title=?,description=?,due_date=?,start_time=?,duration_minutes=?,updated_at=? WHERE id=? AND user_id=?').run(remote.title,remote.description,remote.date,remote.time||null,remote.duration,nowISO(),task.id,userId);
            taskById.set(task.id,{...task,title:remote.title,description:remote.description,due_date:remote.date,start_time:remote.time||null,duration_minutes:remote.duration});snapshots[mapKey]=remote;updated++;
          }else if(localChanged){
            const response=await opened.client.updateCalendarObject({calendarObject:{...object,data:patchTaskIcs(object.data,task)}});
            if(response&&response.ok===false)throw Object.assign(new Error('iCloud 일정 수정이 거부되었습니다.'),{status:502});
            snapshots[mapKey]=local;exported++;
          }else snapshots[mapKey]=remote;
        }
      }
    }
    remoteByCalendar.set(calendar.url,{calendar,byUid});
  }
  const targetCalendar=opened.calendars.find(c=>selectedUrls.has(c.url));
  if(targetCalendar){
    const entry=remoteByCalendar.get(targetCalendar.url)||{calendar:targetCalendar,byUid:new Map()};
    for(const task of taskById.values()){
      const mapped=Object.entries(uidToTaskId).find(([key,id])=>key.startsWith(targetCalendar.url+'|')&&id===task.id);
      if(mapped)continue;
      if(String(task.category||'').startsWith('iCloud 캘린더 ·'))continue;
      const uid='infotype-task-'+task.id+'@infotype.app',mapKey=targetCalendar.url+'|'+uid;
      if(entry.byUid.has(uid)){uidToTaskId[mapKey]=task.id;snapshots[mapKey]=taskSyncShape(task);continue;}
      const response=await opened.client.createCalendarObject({calendar:targetCalendar,filename:'infotype-'+String(task.id).replace(/[^a-zA-Z0-9-]/g,'')+'.ics',iCalString:makeTaskIcs(task,uid)});
      if(response&&response.ok===false)throw Object.assign(new Error('iCloud에 일정을 저장하지 못했어요.'),{status:502});
      uidToTaskId[mapKey]=task.id;snapshots[mapKey]=taskSyncShape(task);exported++;
    }
  }
  await saveIntegration(userId,'apple_caldav',{...saved,uidToTaskId,syncSnapshots:snapshots,lastSyncAt:nowISO(),lastSyncImported:imported,lastSyncUpdated:updated,lastSyncExported:exported});
  res.json({ok:true,imported,updated,exported,skipped,calendarsProcessed,message:calendarsProcessed+'개 캘린더 동기화 완료 · '+updated+'개 갱신 · '+exported+'개 내보냄. 양쪽에서 동시에 수정된 일정은 iCloud 버전을 우선했어요.'});
}));
app.post('/api/calendar/icloud/select',asyncRoute(async(req,res)=>{
  const saved=await getIntegration(req.session.userId,'apple_caldav');
  if(!saved?.email)return res.status(400).json({error:'iCloud 캘린더를 먼저 연결해 주세요.'});
  const urls=Array.isArray(req.body.calendarUrls)?req.body.calendarUrls.map(String):[String(req.body.calendarUrl||'')].filter(Boolean);
  if(!urls.length)return res.status(400).json({error:'캘린더를 하나 이상 선택해 주세요.'});
  const opened=await openIcloudCalDav(saved.email,saved.password);
  const selected=opened.calendars.filter(c=>urls.includes(c.url));
  if(selected.length!==new Set(urls).size)return res.status(400).json({error:'선택한 캘린더 중 찾을 수 없는 항목이 있어요.'});
  await saveIntegration(req.session.userId,'apple_caldav',{...saved,calendarUrl:selected[0].url,calendarName:selected[0].displayName||selected[0].displayname||'iCloud 캘린더',selectedCalendarUrls:selected.map(c=>c.url)});
  res.json({ok:true,selected:selected.length});
}));
app.delete('/api/calendar/icloud/connect',async(req,res)=>{
  await db.prepare('DELETE FROM integrations WHERE user_id=? AND provider=?').run(req.session.userId,'apple_caldav');
  res.json({ok:true});
});

app.post('/api/calendar/apple-source',asyncRoute(async(req,res)=>{
  const url=normalizeAppleCalendarUrl(req.body.url);await fetchAppleCalendarText(url);
  await saveIntegration(req.session.userId,'apple_calendar',{url});res.json({ok:true,connected:true});
}));
app.delete('/api/calendar/apple-source',async(req,res)=>{
  await db.prepare('DELETE FROM integrations WHERE user_id=? AND provider=?').run(req.session.userId,'apple_calendar');res.json({ok:true});
});
app.get('/api/calendar/apple-events',asyncRoute(async(req,res)=>{
  const from=validDate(req.query.from)?req.query.from:todayKST();const to=validDate(req.query.to)?req.query.to:datePlusDays(from,45);
  if(to<from)return res.status(400).json({error:'날짜 범위가 올바르지 않습니다.'});
  res.json(await parseAppleCalendar(req.session.userId,from,to));
}));
function datePlusDays(date,days){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);}

app.post('/api/calendar/import.ics',memoryUpload.single('calendar'),async (req,res)=>{
  if(!req.file)return res.status(400).json({error:'.ics 파일을 선택해 주세요.'});
  let events;try{events=ical.parseICS(req.file.buffer.toString('utf8'));}catch{return res.status(400).json({error:'캘린더 파일을 읽을 수 없습니다.'});}
  const userId=req.session.userId;const saved=await getIntegration(userId,'apple_ics_import')||{};const uidToTaskId={...(saved.uidToTaskId||{})};let imported=0,updated=0,skipped=0;
  for(const item of Object.values(events)){
    if(item.type!=='VEVENT'||!item.start||!item.summary)continue;
    const d=item.start instanceof Date?item.start:new Date(item.start);if(Number.isNaN(d.getTime()))continue;
    const date=calendarItemDate(item,d);
    const time=calendarItemIsAllDay(item)?null:calendarItemTime(item,d);
    const end=item.end?(item.end instanceof Date?item.end:new Date(item.end)):new Date(d.getTime()+1800000);
    const duration=Math.max(5,Math.min(1440,Math.round((end-d)/60000)));
    const uid=String(item.uid||'').trim();let id=uid?uidToTaskId[uid]:null;
    let existing=id?await db.prepare('SELECT * FROM tasks WHERE id=? AND user_id=?').get(id,userId):null;
    if(existing){await db.prepare('UPDATE tasks SET title=?,description=?,due_date=?,start_time=?,duration_minutes=?,updated_at=? WHERE id=? AND user_id=?').run(String(item.summary).slice(0,220),String(item.description||'').slice(0,5000),date,/^\d\d:\d\d$/.test(String(time||''))?time:null,duration,nowISO(),existing.id,userId);updated++;continue;}
    id=uuid();const now=nowISO();
    await db.prepare('INSERT INTO tasks(id,user_id,title,description,due_date,start_time,duration_minutes,category,completed,priority,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,userId,String(item.summary).slice(0,220),String(item.description||'').slice(0,5000),date,/^\d\d:\d\d$/.test(String(time||''))?time:null,duration,'캘린더',false,'normal',now,now);
    if(uid)uidToTaskId[uid]=id;imported++;
  }
  await saveIntegration(userId,'apple_ics_import',{uidToTaskId,lastImportAt:nowISO()});
  res.json({ok:true,imported,updated,skipped});
});

// Google Drive OAuth and imports
app.get('/api/integrations/google/start',asyncRoute(async(req,res)=>{
  const client=getGoogleClient();const state=crypto.randomBytes(24).toString('base64url');req.session.googleOAuthState=state;
  res.redirect(client.generateAuthUrl({access_type:'offline',prompt:'consent',scope:['https://www.googleapis.com/auth/drive.readonly','https://www.googleapis.com/auth/drive.file'],state}));
}));
app.get('/api/integrations/google/callback',asyncRoute(async(req,res)=>{
  if(!req.query.code||!req.query.state||req.query.state!==req.session.googleOAuthState)return res.status(400).send('OAuth state mismatch. Return to INFOtype and retry.');
  delete req.session.googleOAuthState;const client=getGoogleClient();const {tokens}=await client.getToken(String(req.query.code));(await saveIntegration(req.session.userId,'google',tokens));res.redirect('/#integrations');
}));
async function getAuthedDrive(userId) {
  const tokens=(await getIntegration(userId,'google'));if(!tokens)throw Object.assign(new Error('Google Drive를 먼저 연결해 주세요.'),{status:400});
  const client=getGoogleClient();client.setCredentials(tokens);client.on('tokens',async t=>(await saveIntegration(userId,'google',{...tokens,...t})));return google.drive({version:'v3',auth:client});
}
app.get('/api/integrations/google/files',asyncRoute(async(req,res)=>{
  const drive=await getAuthedDrive(req.session.userId);const q=String(req.query.q||'').trim();
  const escapedQ=q.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
  const response=await drive.files.list({q:`trashed = false${q?` and name contains '${escapedQ}'`:''}`,pageSize:100,orderBy:'modifiedTime desc',fields:'files(id,name,mimeType,size,modifiedTime,webViewLink,appProperties)'});
  res.json({files:(response.data.files||[]).map(f=>({id:f.id,name:f.name,mimeType:f.mimeType,size:Number(f.size||0),modifiedTime:f.modifiedTime,webViewLink:f.webViewLink,assessmentId:f.appProperties?.infotypeAssessmentId||'',projectId:f.appProperties?.infotypeProjectId||''}))});
}));
// Drive-native file operations: uploaded bytes stay in memory only and are written directly to the user's Google Drive.
app.post('/api/integrations/google/upload',driveUpload.single('file'),asyncRoute(async(req,res)=>{
  if(!req.file)return res.status(400).json({error:'업로드할 파일을 선택해 주세요.'});
  const drive=await getAuthedDrive(req.session.userId);
  const appProperties={infotypeSource:'INFOtype'};
  if(req.body.project_id)appProperties.infotypeProjectId=String(req.body.project_id).slice(0,120);
  if(req.body.assessment_id)appProperties.infotypeAssessmentId=String(req.body.assessment_id).slice(0,120);
  const created=await drive.files.create({
    requestBody:{name:safeName(req.file.originalname),mimeType:req.file.mimetype||'application/octet-stream',appProperties},
    media:{mimeType:req.file.mimetype||'application/octet-stream',body:Readable.from([req.file.buffer])},
    fields:'id,name,mimeType,size,modifiedTime,webViewLink,appProperties'
  });
  res.status(201).json({file:{id:created.data.id,name:created.data.name,mimeType:created.data.mimeType,size:Number(created.data.size||req.file.size),modifiedTime:created.data.modifiedTime,webViewLink:created.data.webViewLink,assessmentId:created.data.appProperties?.infotypeAssessmentId,projectId:created.data.appProperties?.infotypeProjectId}});
}));
app.get('/api/integrations/google/files/:id/content',asyncRoute(async(req,res)=>{
  const drive=await getAuthedDrive(req.session.userId);
  const meta=await drive.files.get({fileId:String(req.params.id),fields:'id,name,mimeType'});
  const name=safeName(meta.data.name||'download');
  let stream;
  let mime=meta.data.mimeType||'application/octet-stream';
  if(mime==='application/vnd.google-apps.document'||mime==='application/vnd.google-apps.spreadsheet'||mime==='application/vnd.google-apps.presentation'){
    let exportMime='application/pdf',ext='.pdf';
    if(mime==='application/vnd.google-apps.spreadsheet'){exportMime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';ext='.xlsx';}
    if(mime==='application/vnd.google-apps.presentation'){exportMime='application/vnd.openxmlformats-officedocument.presentationml.presentation';ext='.pptx';}
    stream=await drive.files.export({fileId:String(req.params.id),mimeType:exportMime},{responseType:'stream'});mime=exportMime;
    res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(path.basename(name,path.extname(name))+ext)}`);
  } else {
    stream=await drive.files.get({fileId:String(req.params.id),alt:'media'},{responseType:'stream'});
    const inline=/^(image\/(png|jpeg|gif|webp|avif)|application\/pdf|text\/plain)/i.test(mime)&&path.extname(name).toLowerCase()!=='.svg';
    res.setHeader('Content-Disposition',`${inline?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(name)}`);
  }
  res.setHeader('Content-Type',mime);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','private, no-store');
  stream.data.on('error',()=>{if(!res.headersSent)res.status(502);res.end();});stream.data.pipe(res);
}));
app.delete('/api/integrations/google/files/:id',asyncRoute(async(req,res)=>{
  const drive=await getAuthedDrive(req.session.userId);
  await drive.files.delete({fileId:String(req.params.id)});
  res.json({ok:true});
}));
app.post('/api/integrations/google/import',asyncRoute(async(req,res)=>{
  const drive=await getAuthedDrive(req.session.userId);const fileId=String(req.body.fileId||'');if(!fileId)return res.status(400).json({error:'가져올 파일을 선택해 주세요.'});
  const meta=await drive.files.get({fileId,fields:'id,name,mimeType,size'});const sourceName=safeName(meta.data.name);let outputName=sourceName;let outputMime=meta.data.mimeType||'application/octet-stream';let streamResponse;
  if(outputMime.startsWith('application/vnd.google-apps.')) {
    let exportMime='application/pdf', ext='.pdf';
    if(outputMime==='application/vnd.google-apps.spreadsheet'){exportMime='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';ext='.xlsx';}
    else if(outputMime==='application/vnd.google-apps.presentation'){exportMime='application/vnd.openxmlformats-officedocument.presentationml.presentation';ext='.pptx';}
    outputName=`${path.basename(sourceName,path.extname(sourceName))}${ext}`;outputMime=exportMime;
    streamResponse=await drive.files.export({fileId,mimeType:exportMime},{responseType:'stream'});
  } else {
    streamResponse=await drive.files.get({fileId,alt:'media'},{responseType:'stream'});
  }
  const chunks=[];let total=0;for await (const chunk of streamResponse.data){total+=chunk.length;if(total>100*1024*1024)throw Object.assign(new Error('100MB보다 큰 파일은 가져올 수 없습니다.'),{status:413});chunks.push(chunk);}
  const buffer=Buffer.concat(chunks);const record=await fileRecord(req.session.userId,{buffer,originalname:outputName,mimetype:outputMime,size:buffer.length},{original_name:outputName,mime_type:outputMime});
  res.status(201).json(toPublicFile(record));
}));
app.delete('/api/integrations/google',async (req,res)=>{(await db.prepare('DELETE FROM integrations WHERE user_id=? AND provider=?').run(req.session.userId,'google'));res.json({ok:true});});

// Read-only Gmail and iCloud Mail integrations. Secrets/tokens are encrypted through saveIntegration().
function gmailRedirect(){return process.env.GMAIL_REDIRECT_URI||BASE_URL+'/api/integrations/gmail/callback';}
app.get('/api/integrations/gmail/start',asyncRoute(async(req,res)=>{
  const client=getGoogleClient(gmailRedirect());const state=crypto.randomBytes(24).toString('base64url');req.session.gmailOAuthState=state;
  res.redirect(client.generateAuthUrl({access_type:'offline',prompt:'consent',scope:['https://www.googleapis.com/auth/gmail.readonly'],state}));
}));
app.get('/api/integrations/gmail/callback',asyncRoute(async(req,res)=>{
  if(!req.query.code||!req.query.state||req.query.state!==req.session.gmailOAuthState)return res.status(400).send('Gmail OAuth state mismatch. Return to INFOtype and retry.');
  delete req.session.gmailOAuthState;const client=getGoogleClient(gmailRedirect());const result=await client.getToken(String(req.query.code));await saveIntegration(req.session.userId,'gmail',result.tokens);res.redirect('/#mail');
}));
async function getAuthedGmail(userId){
  const tokens=await getIntegration(userId,'gmail');if(!tokens)throw Object.assign(new Error('Gmail을 먼저 연결해 주세요.'),{status:400});
  const client=getGoogleClient(gmailRedirect());client.setCredentials(tokens);client.on('tokens',async fresh=>{await saveIntegration(userId,'gmail',{...tokens,...fresh});});return google.gmail({version:'v1',auth:client});
}
app.get('/api/integrations/gmail/messages',asyncRoute(async(req,res)=>{
  const gmail=await getAuthedGmail(req.session.userId);const listed=await gmail.users.messages.list({userId:'me',maxResults:30,q:'in:inbox newer_than:45d'});const messages=[];
  for(const item of (listed.data.messages||[]).slice(0,20)){try{const result=await gmail.users.messages.get({userId:'me',id:item.id,format:'metadata',metadataHeaders:['Subject','From','Date']});const headers=result.data.payload?.headers||[];const value=name=>headers.find(h=>h.name?.toLowerCase()===name.toLowerCase())?.value||'';messages.push({id:item.id,subject:value('Subject')||'(제목 없음)',from:value('From')||'보낸 사람 미상',date:value('Date'),snippet:String(result.data.snippet||'').slice(0,240),unread:(result.data.labelIds||[]).includes('UNREAD')});}catch(error){console.warn('[INFOtype Gmail message]',error.message);}}
  res.json({messages});
}));
app.get('/api/integrations/gmail/messages/:id',asyncRoute(async(req,res)=>{
  const gmail=await getAuthedGmail(req.session.userId);
  const result=await gmail.users.messages.get({userId:'me',id:String(req.params.id),format:'full'});
  const headers=result.data.payload?.headers||[];
  const value=name=>headers.find(h=>h.name?.toLowerCase()===name.toLowerCase())?.value||'';
  const decode=data=>{try{return Buffer.from(String(data||''),'base64url').toString('utf8');}catch{return '';}};
  let plain='',html='';
  const walk=part=>{
    if(!part)return;
    const type=String(part.mimeType||'').toLowerCase();
    if(part.body?.data){const text=decode(part.body.data);if(type==='text/plain')plain+='\n'+text;else if(type==='text/html')html+='\n'+text;}
    for(const child of part.parts||[])walk(child);
  };
  walk(result.data.payload);
  const body=(plain.trim()||html.replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<script[\s\S]*?<\/script>/gi,' ').replace(/<[^>]+>/g,' ').replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/\s+/g,' ').trim()).slice(0,30000);
  res.json({id:result.data.id,subject:value('Subject')||'(제목 없음)',from:value('From')||'보낸 사람 미상',date:value('Date'),snippet:String(result.data.snippet||'').slice(0,1000),body});
}));
app.delete('/api/integrations/gmail',async(req,res)=>{await db.prepare('DELETE FROM integrations WHERE user_id=? AND provider=?').run(req.session.userId,'gmail');res.json({ok:true});});
app.post('/api/integrations/icloud-mail',asyncRoute(async(req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase(),appPassword=String(req.body.appPassword||'').replace(/[\s-]/g,'');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||appPassword.length<8)return res.status(400).json({error:'iCloud 이메일과 앱 전용 암호를 확인해 주세요.'});
  const client=new ImapFlow({host:'imap.mail.me.com',port:993,secure:true,auth:{user:email,pass:appPassword},logger:false,disableAutoIdle:true});
  try{await client.connect();await client.logout();}catch(error){try{await client.close();}catch{}return res.status(400).json({error:'iCloud Mail 연결에 실패했어요. Apple 계정에서 앱 전용 암호를 만들었는지 확인해 주세요.'});}
  await saveIntegration(req.session.userId,'icloud_mail',{email,appPassword});res.json({ok:true,email});
}));
app.get('/api/integrations/icloud-mail/messages',asyncRoute(async(req,res)=>{
  const credentials=await getIntegration(req.session.userId,'icloud_mail');if(!credentials?.email||!credentials?.appPassword)throw Object.assign(new Error('iCloud Mail을 먼저 연결해 주세요.'),{status:400});
  const client=new ImapFlow({host:'imap.mail.me.com',port:993,secure:true,auth:{user:credentials.email,pass:credentials.appPassword},logger:false,disableAutoIdle:true});const messages=[];
  try{await client.connect();const lock=await client.getMailboxLock('INBOX');try{const uids=await client.search({all:true},{uid:true});const latest=(uids||[]).slice(-20).reverse();for await(const item of client.fetch(latest,{uid:true,envelope:true,internalDate:true,flags:true},{uid:true})){messages.push({id:String(item.uid),subject:String(item.envelope?.subject||'(제목 없음)'),from:String(item.envelope?.from?.map(x=>x.name||x.address).join(', ')||'보낸 사람 미상'),date:(item.internalDate||new Date()).toISOString(),snippet:'첨부파일과 본문은 자동 다운로드하지 않아요.',unread:!item.flags?.has('\\Seen')});}}finally{lock.release();}}finally{try{await client.logout();}catch{try{await client.close();}catch{}}}
  res.json({email:credentials.email,messages});
}));
app.delete('/api/integrations/icloud-mail',async(req,res)=>{await db.prepare('DELETE FROM integrations WHERE user_id=? AND provider=?').run(req.session.userId,'icloud_mail');res.json({ok:true});});
// Kakao OAuth and daily "me" message
app.get('/api/integrations/kakao/start',(req,res)=>{
  if(!process.env.KAKAO_REST_API_KEY)return res.status(503).send('KAKAO_REST_API_KEY 설정이 필요합니다.');
  const state=crypto.randomBytes(24).toString('base64url');req.session.kakaoOAuthState=state;
  const u=new URL('https://kauth.kakao.com/oauth/authorize');u.searchParams.set('client_id',process.env.KAKAO_REST_API_KEY);u.searchParams.set('redirect_uri',getKakaoRedirect());u.searchParams.set('response_type','code');u.searchParams.set('scope','talk_message');u.searchParams.set('state',state);res.redirect(u.toString());
});
app.get('/api/integrations/kakao/callback',asyncRoute(async(req,res)=>{
  if(!req.query.code||req.query.state!==req.session.kakaoOAuthState)return res.status(400).send('OAuth state mismatch. Return to INFOtype and retry.');delete req.session.kakaoOAuthState;
  const kakaoTokenParams={grant_type:'authorization_code',client_id:process.env.KAKAO_REST_API_KEY,redirect_uri:getKakaoRedirect(),code:String(req.query.code)};if(process.env.KAKAO_CLIENT_SECRET)kakaoTokenParams.client_secret=process.env.KAKAO_CLIENT_SECRET;const body=new URLSearchParams(kakaoTokenParams);
  const response=await fetch('https://kauth.kakao.com/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});const tokens=await response.json();if(!response.ok)throw Object.assign(new Error('카카오 토큰 발급에 실패했습니다.'),{status:502});
  (await saveIntegration(req.session.userId,'kakao',{...tokens,expires_at:Date.now()+Number(tokens.expires_in||0)*1000}));res.redirect('/#integrations');
}));
async function kakaoAccessToken(userId) {
  let tokens=(await getIntegration(userId,'kakao'));if(!tokens)throw Object.assign(new Error('카카오톡을 먼저 연결해 주세요.'),{status:400});
  if(tokens.expires_at && tokens.expires_at<Date.now()+60000 && tokens.refresh_token && process.env.KAKAO_REST_API_KEY){
    const body=new URLSearchParams({grant_type:'refresh_token',client_id:process.env.KAKAO_REST_API_KEY,refresh_token:tokens.refresh_token});const response=await fetch('https://kauth.kakao.com/oauth/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});const fresh=await response.json();if(response.ok){tokens={...tokens,...fresh,expires_at:Date.now()+Number(fresh.expires_in||tokens.expires_in||0)*1000};(await saveIntegration(userId,'kakao',tokens));}
  }
  return tokens.access_token;
}
async function sendKakaoMemo(userId,message) {
  const accessToken=await kakaoAccessToken(userId);const template={object_type:'text',text:String(message).slice(0,1000),link:{web_url:BASE_URL,mobile_web_url:BASE_URL}};
  const body=new URLSearchParams({template_object:JSON.stringify(template)});const response=await fetch('https://kapi.kakao.com/v2/api/talk/memo/default/send',{method:'POST',headers:{Authorization:`Bearer ${accessToken}`,'Content-Type':'application/x-www-form-urlencoded;charset=utf-8'},body});const data=await response.json();if(!response.ok)throw Object.assign(new Error(data.msg||'카카오톡 메시지 발송에 실패했습니다.'),{status:502});return data;
}
async function reminderMessage(userId) {
  const today=todayKST();const date=new Date(`${today}T12:00:00+09:00`);date.setDate(date.getDate()+1);const tomorrow=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
  const tasks=(await db.prepare('SELECT title,start_time,duration_minutes FROM tasks WHERE user_id=? AND due_date=? AND completed=false ORDER BY start_time').all(userId,tomorrow));
  const assessments=(await db.prepare('SELECT title,subject,deadline FROM assessments WHERE user_id=? AND deadline>=? AND deadline<=? AND status!=\'submitted\' ORDER BY deadline').all(userId,today,tomorrow));
  const lines=[`INFOtype · ${tomorrow} 일정 요약`];if(tasks.length){lines.push('','내일 할 일');tasks.slice(0,8).forEach(t=>lines.push(`· ${t.start_time?`${t.start_time} `:''}${t.title} (${t.duration_minutes}분)`));}else lines.push('','내일 등록된 할 일이 없습니다.');
  if(assessments.length){lines.push('','다가오는 수행평가');assessments.slice(0,5).forEach(a=>lines.push(`· ${a.subject} · ${a.title} (${a.deadline})`));}return lines.join('\n');
}
app.post('/api/integrations/kakao/test',asyncRoute(async(req,res)=>{const data=await sendKakaoMemo(req.session.userId,(await reminderMessage(req.session.userId)));res.json({ok:true,data});}));
app.delete('/api/integrations/kakao',async (req,res)=>{(await db.prepare('DELETE FROM integrations WHERE user_id=? AND provider=?').run(req.session.userId,'kakao'));res.json({ok:true});});

// Account security / recovery
app.get('/api/security/passkeys',async (req,res)=>res.json((await getPasskeys(req.session.userId))));
app.post('/api/auth/passkey/register/options',asyncRoute(async(req,res)=>{
  const user=(await getUser(req.session.userId));const phone=decryptText(user.phone_enc);const current=(await getPasskeys(user.id));
  const options=await generateRegistrationOptions({rpName:'INFOtype',rpID:RP_ID,userID:Buffer.from(user.id),userName:`infotype-${user.id.slice(0,8)}`,userDisplayName:'INFOtype 개인 계정',attestationType:'none',
    authenticatorSelection:{authenticatorAttachment:'platform',residentKey:'required',userVerification:'required'},excludeCredentials:current.map(p=>({id:p.credential_id,transports:parseJSONValue(p.transports_json,[])})),
    timeout:60000, supportedAlgorithmIDs:[-7,-257]});
  req.session.webauthnChallenge=options.challenge;req.session.webauthnMode='registration';res.json(options);
}));
app.post('/api/auth/passkey/register/verify',asyncRoute(async(req,res)=>{
  const challenge=req.session.webauthnChallenge;if(!challenge||req.session.webauthnMode!=='registration')return res.status(400).json({error:'패스키 등록 요청이 만료되었습니다. 다시 시도해 주세요.'});
  const verification=await verifyRegistrationResponse({response:req.body.response,expectedChallenge:challenge,expectedOrigin:BASE_URL,expectedRPID:RP_ID,requireUserVerification:true});
  if(!verification.verified||!verification.registrationInfo)return res.status(400).json({error:'패스키 등록을 확인할 수 없습니다.'});
  const info=verification.registrationInfo;const c=info.credential;
  const id=uuid();(await db.prepare(`INSERT INTO passkeys(id,user_id,credential_id,public_key,counter,transports_json,device_type,backed_up,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
    .run(id,req.session.userId,c.id,Buffer.from(c.publicKey).toString('base64url'),Number(c.counter||0),JSON.stringify(c.transports||[]),info.credentialDeviceType||null,Boolean(info.credentialBackedUp),nowISO()));
  if(req.session.recoveryMode){(await db.prepare('DELETE FROM passkeys WHERE user_id=? AND id<>?').run(req.session.userId,id));req.session.recoveryMode=false;}
  delete req.session.webauthnChallenge;delete req.session.webauthnMode;res.json({ok:true,passkeys:(await getPasskeys(req.session.userId))});
}));
app.delete('/api/security/passkeys/:id',async (req,res)=>{
  const count=(await db.prepare('SELECT count(*) c FROM passkeys WHERE user_id=?').get(req.session.userId)).c;
  if(count<=1)return res.status(400).json({error:'마지막 패스키는 삭제할 수 없습니다. 새 패스키를 먼저 등록해 주세요.'});
  const r=(await db.prepare('DELETE FROM passkeys WHERE id=? AND user_id=?').run(req.params.id,req.session.userId));res.json({ok:r.changes>0});
});
app.get('/api/integrations/status',async (req,res)=>{
  const user=(await getUser(req.session.userId)),settings=userSettings(user);res.json({google:!!(await getIntegration(user.id,'google')),kakao:!!(await getIntegration(user.id,'kakao')),neis:!!(await getIntegration(user.id,'neis'))?.apiKey||!!process.env.NEIS_API_KEY,
    phone:maskPhone(decryptText(user.phone_enc)),passkeys:(await getPasskeys(user.id)).length,schoolConfigured:Boolean(settings.schoolOfficeCode&&settings.schoolCode),dailyKakao:Boolean(settings.dailyKakao),dailyKakaoTime:settings.dailyKakaoTime||'20:00'});
});

// Send daily Kakao memo when opted-in and the configured Korea-local minute arrives.
cron.schedule('* * * * *',async()=>{
  const day=todayKST();const time=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Seoul',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date());
  const users=(await db.prepare('SELECT * FROM users').all());
  for(const user of users){
    const s=userSettings(user);if(!s.dailyKakao||String(s.dailyKakaoTime||'20:00')!==time||s.dailyKakaoSentDate===day||!(await getIntegration(user.id,'kakao')))continue;
    try{await sendKakaoMemo(user.id,(await reminderMessage(user.id)));s.dailyKakaoSentDate=day;(await db.prepare('UPDATE users SET settings_json=? WHERE id=?').run(JSON.stringify(s),user.id));}
    catch(e){console.error(`[INFOtype] Kakao daily reminder failed for user ${user.id}:`,e.message);}
  }
},{timezone:'Asia/Seoul'});

// Minimal service-worker-friendly static serving, then SPA fallback.
app.use('/vendor/@simplewebauthn/browser',express.static(path.join(ROOT,'node_modules/@simplewebauthn/browser'),{index:false,dotfiles:'deny',fallthrough:false,maxAge:'1d'}));
app.use('/vendor/three',express.static(path.join(ROOT,'node_modules/three'),{index:false,dotfiles:'deny',fallthrough:false,maxAge:'1d'}));
app.use(express.static(PUBLIC_DIR,{index:'index.html',dotfiles:'deny',maxAge:process.env.NODE_ENV==='production'?'1h':0}));
app.get('*',(req,res)=>res.sendFile(path.join(PUBLIC_DIR,'index.html')));
app.use((err,req,res,next)=>{
  if(res.headersSent)return next(err);
  const status=Number(err.status||err.statusCode||500);if(status>=500)console.error('[INFOtype error]',err);
  if(req.path.startsWith('/api/'))return res.status(status).json({error:status>=500?(process.env.NODE_ENV==='production'?'요청을 처리하지 못했습니다. 서버 설정을 확인해 주세요.':err.message):err.message||'요청을 처리할 수 없습니다.'});
  res.status(status).send(status>=500?'서버 오류가 발생했습니다.':'요청을 처리할 수 없습니다.');
});

async function ensureRuntimeSchema() {
  await pool.query(`CREATE TABLE IF NOT EXISTS public.recurring_events (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,title TEXT NOT NULL,category TEXT NOT NULL DEFAULT '학원',weekday INTEGER NOT NULL DEFAULT 1 CHECK (weekday BETWEEN 0 AND 6),start_time TEXT NOT NULL,end_time TEXT NOT NULL,location TEXT NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_recurring_events_user_weekday ON public.recurring_events (user_id, weekday, start_time)');
  await pool.query(`CREATE TABLE IF NOT EXISTS public.weekly_schedule_entries (id TEXT PRIMARY KEY,user_id TEXT NOT NULL,date DATE NOT NULL,title TEXT NOT NULL,category TEXT NOT NULL DEFAULT '개인',start_time TEXT NOT NULL DEFAULT '',end_time TEXT NOT NULL DEFAULT '',location TEXT NOT NULL DEFAULT '',created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await pool.query('CREATE INDEX IF NOT EXISTS idx_weekly_schedule_user_date ON public.weekly_schedule_entries (user_id, date, start_time)');
}
ensureRuntimeSchema().then(()=>app.listen(PORT, '0.0.0.0', ()=>{
  console.log(`\nINFOtype running: ${BASE_URL}`);
  console.log(`Passkey RP ID: ${RP_ID}`);
  console.log(`Mode: ${process.env.NODE_ENV||'development'}`);
  if(!process.env.TWILIO_ACCOUNT_SID)console.log('SMS: development OTP is printed in this terminal. Configure Twilio before public deployment.');
  if(!process.env.GOOGLE_CLIENT_ID)console.log('Google Drive: OAuth not configured yet.');
  if(!process.env.KAKAO_REST_API_KEY)console.log('Kakao: OAuth not configured yet.');
})).catch(error=>{console.error('[INFOtype schema startup]',error.message);process.exitCode=1;});
