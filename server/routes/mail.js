// @ts-check
import { Router } from 'express';
import { gmail as googleGmail } from '@googleapis/gmail';
import { ImapFlow } from 'imapflow';
import { deleteIntegration, getIntegration, saveIntegration } from '../lib/accounts.js';
import { badRequest, upstream } from '../lib/errors.js';
import { parse, z } from '../lib/validate.js';
import { authedClient } from './google.js';

const router = Router();

/** Strip HTML to readable plain text (mail bodies are shown as text only). */
export function htmlToText(/** @type {string} */ html) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

// Gmail (read-only) ------------------------------------------------------------
async function gmail(/** @type {string} */ userId) {
  return googleGmail({ version: 'v1', auth: await authedClient(userId, 'gmail') });
}

router.get('/gmail/messages', async (req, res) => {
  const g = await gmail(req.session.userId);
  const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim().slice(0, 200) : 'in:inbox newer_than:60d';
  const listed = await g.users.messages.list({ userId: 'me', maxResults: 25, q, pageToken: typeof req.query.page === 'string' ? req.query.page : undefined });
  const messages = await Promise.all(
    (listed.data.messages || []).map(async (m) => {
      const r = await g.users.messages.get({ userId: 'me', id: String(m.id), format: 'metadata', metadataHeaders: ['Subject', 'From', 'Date'] });
      const h = (/** @type {string} */ n) => r.data.payload?.headers?.find((x) => x.name?.toLowerCase() === n.toLowerCase())?.value || '';
      return { id: m.id, subject: h('Subject') || '(제목 없음)', from: h('From'), date: h('Date'), snippet: r.data.snippet || '', unread: (r.data.labelIds || []).includes('UNREAD') };
    }),
  );
  res.json({ messages, next: listed.data.nextPageToken || null });
});

router.get('/gmail/messages/:id', async (req, res) => {
  const g = await gmail(req.session.userId);
  const r = await g.users.messages.get({ userId: 'me', id: String(req.params.id), format: 'full' });
  const h = (/** @type {string} */ n) => r.data.payload?.headers?.find((x) => x.name?.toLowerCase() === n.toLowerCase())?.value || '';
  let plain = '';
  let html = '';
  /** @type {{ name: string, size: number }[]} */
  const attachments = [];
  const walk = (/** @type {any} */ part) => {
    if (!part) return;
    const type = String(part.mimeType || '').toLowerCase();
    if (part.filename) attachments.push({ name: part.filename, size: Number(part.body?.size || 0) });
    else if (part.body?.data) {
      const text = Buffer.from(part.body.data, 'base64url').toString('utf8');
      if (type === 'text/plain') plain += `${text}\n`;
      else if (type === 'text/html') html += text;
    }
    for (const child of part.parts || []) walk(child);
  };
  walk(r.data.payload);
  res.json({ id: r.data.id, subject: h('Subject') || '(제목 없음)', from: h('From'), to: h('To'), date: h('Date'), body: (plain.trim() || htmlToText(html)).slice(0, 60_000), attachments });
});

router.delete('/gmail', async (req, res) => {
  await deleteIntegration(req.session.userId, 'gmail');
  res.json({ ok: true });
});

// iCloud Mail (IMAP, app-specific password) -------------------------------------
const imap = (/** @type {{ email: string, appPassword: string }} */ c) =>
  new ImapFlow({ host: 'imap.mail.me.com', port: 993, secure: true, auth: { user: c.email, pass: c.appPassword }, logger: false, disableAutoIdle: true });

async function withMailbox(/** @type {string} */ userId, /** @type {(client: ImapFlow) => Promise<any>} */ fn) {
  const creds = await getIntegration(userId, 'icloud_mail');
  if (!creds?.email) throw badRequest('iCloud 메일을 먼저 연결해 주세요.');
  const client = imap(creds);
  try {
    await client.connect();
  } catch {
    throw upstream('iCloud 메일에 연결하지 못했어요. 앱 전용 암호를 확인해 주세요.');
  }
  const lock = await client.getMailboxLock('INBOX');
  try {
    return await fn(client);
  } finally {
    lock.release();
    await client.logout().catch(() => client.close());
  }
}

router.post('/icloud-mail', async (req, res) => {
  const b = parse(z.object({ email: z.string().trim().toLowerCase().email('iCloud 이메일을 확인해 주세요.'), appPassword: z.string().transform((v) => v.replace(/[\s-]/g, '')) }), req.body);
  if (b.appPassword.length < 8) throw badRequest('앱 전용 암호를 확인해 주세요.');
  const client = imap(b);
  try {
    await client.connect();
    await client.logout();
  } catch {
    throw badRequest('iCloud 메일에 연결하지 못했어요. Apple ID 설정에서 앱 전용 암호를 만들었는지 확인해 주세요.');
  }
  await saveIntegration(req.session.userId, 'icloud_mail', b);
  res.json({ ok: true, email: b.email });
});

router.get('/icloud-mail/messages', async (req, res) => {
  const messages = await withMailbox(req.session.userId, async (client) => {
    const status = /** @type {any} */ (client.mailbox);
    const total = Number(status?.exists || 0);
    if (!total) return [];
    const out = [];
    for await (const m of client.fetch(`${Math.max(1, total - 24)}:*`, { uid: true, envelope: true, flags: true, internalDate: true })) {
      out.push({
        id: String(m.uid),
        subject: m.envelope?.subject || '(제목 없음)',
        from: m.envelope?.from?.map((x) => (x.name ? `${x.name} <${x.address}>` : x.address)).join(', ') || '',
        date: m.internalDate instanceof Date ? m.internalDate.toISOString() : String(m.internalDate || ''),
        unread: !m.flags?.has('\\Seen'),
        snippet: '',
      });
    }
    return out.reverse();
  });
  res.json({ messages, next: null });
});

router.get('/icloud-mail/messages/:uid', async (req, res) => {
  const uid = String(req.params.uid);
  if (!/^\d+$/.test(uid)) throw badRequest('잘못된 메일입니다.');
  const message = await withMailbox(req.session.userId, async (client) => {
    const m = await client.fetchOne(uid, { uid: true, envelope: true, bodyStructure: true, internalDate: true }, { uid: true });
    if (!m) return null;
    /** @type {string[]} */
    const textParts = [];
    /** @type {string[]} */
    const htmlParts = [];
    const walk = (/** @type {any} */ node) => {
      if (!node) return;
      if (node.childNodes) node.childNodes.forEach(walk);
      else if (node.type === 'text/plain' && node.disposition !== 'attachment') textParts.push(node.part || '1');
      else if (node.type === 'text/html' && node.disposition !== 'attachment') htmlParts.push(node.part || '1');
    };
    walk(m.bodyStructure);
    const part = textParts[0] || htmlParts[0];
    let body = '';
    if (part) {
      const { content } = await client.download(uid, part, { uid: true, maxBytes: 2 * 1024 * 1024 });
      const chunks = [];
      for await (const c of content) chunks.push(c);
      body = Buffer.concat(chunks).toString('utf8');
      if (!textParts[0]) body = htmlToText(body);
    }
    return {
      id: uid,
      subject: m.envelope?.subject || '(제목 없음)',
      from: m.envelope?.from?.map((x) => x.address).join(', ') || '',
      to: m.envelope?.to?.map((x) => x.address).join(', ') || '',
      date: m.internalDate instanceof Date ? m.internalDate.toISOString() : String(m.internalDate || ''),
      body: body.slice(0, 60_000),
      attachments: [],
    };
  });
  if (!message) throw badRequest('메일을 찾을 수 없어요.');
  res.json(message);
});

router.delete('/icloud-mail', async (req, res) => {
  await deleteIntegration(req.session.userId, 'icloud_mail');
  res.json({ ok: true });
});

export default router;
