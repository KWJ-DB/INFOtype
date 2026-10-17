// @ts-check
import path from 'node:path';
import { Readable } from 'node:stream';
import { Router } from 'express';
import { drive as googleDrive } from '@googleapis/drive';
import { OAuth2Client } from 'google-auth-library';
import { config } from '../config.js';
import { exec } from '../db/pool.js';
import { deleteIntegration, getIntegration, saveIntegration } from '../lib/accounts.js';
import { randomToken } from '../lib/crypto.js';
import { badRequest, unavailable } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { safeName, upload } from '../middleware.js';
import { publicFile, storeFile } from './files.js';

const router = Router();
export const googleCallbacks = Router();

const SCOPES = {
  google: ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive.readonly'],
  gmail: ['https://www.googleapis.com/auth/gmail.readonly'],
};
const REDIRECT = { google: config.google.driveRedirect, gmail: config.google.gmailRedirect };

export function oauthClient(/** @type {'google' | 'gmail'} */ provider) {
  if (!config.google.clientId || !config.google.clientSecret) throw unavailable('Google OAuth가 아직 설정되지 않았어요. (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)');
  return new OAuth2Client({ clientId: config.google.clientId, clientSecret: config.google.clientSecret, redirectUri: REDIRECT[provider] });
}

/** OAuth client with stored tokens; refreshed tokens are re-saved. */
export async function authedClient(/** @type {string} */ userId, /** @type {'google' | 'gmail'} */ provider) {
  const tokens = await getIntegration(userId, provider);
  if (!tokens) throw badRequest(provider === 'gmail' ? 'Gmail을 먼저 연결해 주세요.' : 'Google Drive를 먼저 연결해 주세요.');
  const client = oauthClient(provider);
  client.setCredentials(tokens);
  client.on('tokens', (fresh) => {
    saveIntegration(userId, provider, { ...tokens, ...fresh }).catch((err) => logger.warn({ err: err.message }, 'token refresh save failed'));
  });
  return client;
}

for (const provider of /** @type {const} */ (['google', 'gmail'])) {
  router.get(`/${provider}/start`, (req, res) => {
    const state = randomToken(24);
    req.session.oauthState = { provider, state };
    const url = oauthClient(provider).generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES[provider], state, include_granted_scopes: true });
    res.json({ url });
  });
  googleCallbacks.get(`/${provider}/callback`, async (req, res) => {
    const expected = req.session.oauthState;
    delete req.session.oauthState;
    if (!req.session.userId) return res.redirect('/?error=login');
    if (!expected || expected.provider !== provider || req.query.state !== expected.state || !req.query.code) return res.redirect(`/settings/connections?error=${provider}`);
    const { tokens } = await oauthClient(provider).getToken(String(req.query.code));
    await saveIntegration(req.session.userId, provider, tokens);
    res.redirect(`/settings/connections?connected=${provider}`);
  });
}

router.delete('/google', async (req, res) => {
  await deleteIntegration(req.session.userId, 'google');
  res.json({ ok: true });
});

const GOOGLE_EXPORTS = /** @type {Record<string, [string, string]>} */ ({
  'application/vnd.google-apps.document': ['application/pdf', '.pdf'],
  'application/vnd.google-apps.spreadsheet': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  'application/vnd.google-apps.presentation': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  'application/vnd.google-apps.drawing': ['image/png', '.png'],
});

async function drive(/** @type {string} */ userId) {
  return googleDrive({ version: 'v3', auth: await authedClient(userId, 'google') });
}

/** Copy an uploaded file to the user's Drive when connected. */
export async function mirrorToDrive(/** @type {string} */ userId, /** @type {any} */ file, /** @type {Buffer} */ buffer) {
  if (!(await getIntegration(userId, 'google'))) return { skipped: true };
  const d = await drive(userId);
  const created = await d.files.create({
    requestBody: { name: file.original_name, mimeType: file.mime_type, appProperties: { infotypeFileId: String(file.id) } },
    media: { mimeType: file.mime_type, body: Readable.from([buffer]) },
    fields: 'id',
  });
  await exec('UPDATE files SET google_drive_file_id=$1 WHERE id=$2', [created.data.id, file.id]);
  file.google_drive_file_id = created.data.id;
  return { synced: true };
}

router.get('/google/files', async (req, res) => {
  const d = await drive(req.session.userId);
  const q = String(req.query.q || '').trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const folder = String(req.query.folder || '').replace(/[^A-Za-z0-9_-]/g, '');
  const clauses = ['trashed = false'];
  if (q) clauses.push(`name contains '${q}'`);
  if (folder) clauses.push(`'${folder}' in parents`);
  const r = await d.files.list({
    q: clauses.join(' and '),
    pageSize: 100,
    pageToken: typeof req.query.page === 'string' ? req.query.page : undefined,
    orderBy: 'folder,modifiedTime desc',
    fields: 'nextPageToken, files(id,name,mimeType,size,modifiedTime,webViewLink,iconLink)',
  });
  res.json({
    next: r.data.nextPageToken || null,
    files: (r.data.files || []).map((f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, size: Number(f.size || 0), modifiedTime: f.modifiedTime, webViewLink: f.webViewLink, folder: f.mimeType === 'application/vnd.google-apps.folder' })),
  });
});

router.post('/google/upload', upload.single('file'), async (req, res) => {
  if (!req.file) throw badRequest('올릴 파일을 선택해 주세요.');
  const d = await drive(req.session.userId);
  const created = await d.files.create({
    requestBody: { name: safeName(req.file.originalname), mimeType: req.file.mimetype, appProperties: { infotypeSource: 'INFOtype' } },
    media: { mimeType: req.file.mimetype, body: Readable.from([req.file.buffer]) },
    fields: 'id,name,mimeType,size,modifiedTime,webViewLink',
  });
  res.status(201).json(created.data);
});

router.get('/google/files/:id/content', async (req, res) => {
  const d = await drive(req.session.userId);
  const id = String(req.params.id);
  const meta = await d.files.get({ fileId: id, fields: 'id,name,mimeType' });
  const name = safeName(meta.data.name || 'download');
  const exp = GOOGLE_EXPORTS[meta.data.mimeType || ''];
  const stream = exp
    ? await d.files.export({ fileId: id, mimeType: exp[0] }, { responseType: 'stream' })
    : await d.files.get({ fileId: id, alt: 'media' }, { responseType: 'stream' });
  const type = exp ? exp[0] : meta.data.mimeType || 'application/octet-stream';
  const filename = exp ? `${path.basename(name, path.extname(name))}${exp[1]}` : name;
  const inline = /^(image\/(png|jpeg|gif|webp)|application\/pdf|text\/plain)/.test(type) && req.query.download !== '1';
  res.setHeader('Content-Type', type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(filename)}`);
  /** @type {any} */ (stream.data).on('error', () => res.destroy()).pipe(res);
});

/** Copy a Drive file into INFOtype storage (Google Docs are exported). */
router.post('/google/import', async (req, res) => {
  const fileId = String(req.body?.fileId || '');
  if (!fileId) throw badRequest('가져올 파일을 선택해 주세요.');
  const d = await drive(req.session.userId);
  const meta = await d.files.get({ fileId, fields: 'id,name,mimeType,size' });
  const exp = GOOGLE_EXPORTS[meta.data.mimeType || ''];
  if (!exp && meta.data.mimeType?.startsWith('application/vnd.google-apps.')) throw badRequest('이 형식의 Google 파일은 가져올 수 없어요.');
  const stream = exp
    ? await d.files.export({ fileId, mimeType: exp[0] }, { responseType: 'stream' })
    : await d.files.get({ fileId, alt: 'media' }, { responseType: 'stream' });
  const chunks = [];
  let total = 0;
  for await (const chunk of /** @type {any} */ (stream.data)) {
    total += chunk.length;
    if (total > config.storage.maxFileBytes) throw badRequest('파일이 너무 커서 가져올 수 없어요.');
    chunks.push(chunk);
  }
  const base = safeName(meta.data.name || 'drive-file');
  const name = exp ? `${path.basename(base, path.extname(base))}${exp[1]}` : base;
  const record = await storeFile(req.session.userId, { buffer: Buffer.concat(chunks), name, mime: exp ? exp[0] : meta.data.mimeType || undefined }, {
    project_id: req.body?.project_id || null,
  });
  await exec('UPDATE files SET google_drive_file_id=$1 WHERE id=$2', [fileId, record?.id]);
  res.status(201).json(publicFile({ ...record, google_drive_file_id: fileId }));
});

export default router;
