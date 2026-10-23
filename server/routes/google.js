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
import { safeName } from '../middleware.js';

const router = Router();
export const googleCallbacks = Router();

const SCOPES = {
  google: ['https://www.googleapis.com/auth/drive.file', 'https://www.googleapis.com/auth/drive.readonly'],
  gmail: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'],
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

export const GOOGLE_EXPORTS = /** @type {Record<string, [string, string]>} */ ({
  'application/vnd.google-apps.document': ['application/pdf', '.pdf'],
  'application/vnd.google-apps.spreadsheet': ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  'application/vnd.google-apps.presentation': ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  'application/vnd.google-apps.drawing': ['image/png', '.png'],
});

async function drive(/** @type {string} */ userId) {
  return googleDrive({ version: 'v3', auth: await authedClient(userId, 'google') });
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

export default router;
