// @ts-check
// Shared test harness: fresh database schema + an in-process API server.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://infotype:infotype@localhost:5432/infotype_test';
process.env.DATABASE_SSL = 'disable';
process.env.INITIAL_REGISTRATION_SECRET = 'test-setup-secret';
process.env.BASE_URL = 'http://localhost:5173';
process.env.LOCAL_STORAGE_DIR = new URL('../data/test-uploads', import.meta.url).pathname;
process.env.SUPABASE_URL = '';
process.env.GOOGLE_CLIENT_ID = 'test-client-id';
process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';

const { pool } = await import('../server/db/pool.js');
const { migrate } = await import('../server/db/migrate.js');
const { createApp } = await import('../server/app.js');

export async function resetDatabase() {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  // what Supabase gives every database (the RLS migrations name them); a plain local Postgres has none
  await pool.query(`CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULL::uuid $$;
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$;`);
  await migrate();
}

/** Start the app on a random port. */
export async function startServer() {
  const server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { server, base: `http://127.0.0.1:${port}` };
}

/** Minimal cookie-keeping API client. */
export class Client {
  constructor(/** @type {string} */ base) {
    this.base = base;
    this.cookie = '';
    this.csrf = '';
  }
  async request(/** @type {string} */ method, /** @type {string} */ path, /** @type {any} */ body, /** @type {Record<string,string>} */ headers = {}) {
    /** @type {Record<string,string>} */
    const h = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    if (this.csrf) h['x-csrf-token'] = this.csrf;
    let payload = body;
    if (body !== undefined && !(body instanceof FormData)) {
      h['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(this.base + path, { method, headers: h, body: payload, redirect: 'manual' });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0];
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  get(/** @type {string} */ p) { return this.request('GET', p); }
  post(/** @type {string} */ p, /** @type {any} */ b = {}) { return this.request('POST', p, b); }
  put(/** @type {string} */ p, /** @type {any} */ b = {}) { return this.request('PUT', p, b); }
  patch(/** @type {string} */ p, /** @type {any} */ b = {}) { return this.request('PATCH', p, b); }
  del(/** @type {string} */ p) { return this.request('DELETE', p); }
  async login(/** @type {string} */ userId = '') {
    const r = await this.post('/api/auth/test-login', userId ? { userId } : {});
    this.csrf = r.data.csrfToken;
    return r.data.userId;
  }
}

export { pool };
