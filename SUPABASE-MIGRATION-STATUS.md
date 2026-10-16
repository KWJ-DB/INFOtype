# INFOtype — Supabase PostgreSQL runtime migration

## Current package changes

- Runtime queries now use `pg` against Supabase PostgreSQL instead of opening `data/infotype.sqlite`.
- Express sessions are stored in PostgreSQL with `connect-pg-simple`.
- File uploads/downloads/deletes use the private Supabase Storage bucket `infotype-files`; upload metadata is stored in `public.files`.
- Existing API routes and frontend files are retained.
- `supabase/migrations/202610170002_postgres_runtime.sql` is the idempotent schema migration aligned with UUID IDs in the existing Supabase project.
- The app checks for required production secrets and includes a database health query.

## Required Supabase migration

Run `supabase/migrations/202610170002_postgres_runtime.sql` in Supabase SQL Editor. The SQL creates missing tables/columns, aligns UUID relations, enables RLS, and ensures the private Storage bucket exists. Do not run the older text-ID baseline migration after this one.

## Required Render environment variables

- `NODE_ENV=production`
- `BASE_URL=https://<your-netlify-site>.netlify.app`
- `RP_ID=<hostname only, e.g. your-site.netlify.app>`
- `SESSION_SECRET=<random secret, at least 32 characters>`
- `TOKEN_ENCRYPTION_KEY=<base64 output of openssl rand -base64 32>`
- `DATABASE_URL=<Supabase PostgreSQL Session Pooler URI>`
- `DATABASE_SSL=require`
- `SUPABASE_URL=https://<project-ref>.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY=<server-only secret key>`
- `SUPABASE_STORAGE_BUCKET=infotype-files`

For Render, prefer the Supabase **Session Pooler** connection URI, which is usually more compatible with IPv4-only outbound hosts than the direct database hostname. Enter the database password only in Render's secret environment settings. Never put the service-role/secret key in Netlify variables or client-side code.

## Deploy sequence

1. Apply the SQL migration above.
2. Push this project to a private GitHub repository.
3. Create a Render Web Service from that repository. Render uses `render.yaml` build/start settings; fill in all `sync: false` variables in Render's Environment tab.
4. After Render is deployed, copy the Render hostname into both proxy targets in `netlify.toml`, replacing `YOUR-INFOtype-BACKEND.onrender.com`, then commit the change.
5. Create a Netlify site from the same GitHub repository. Base directory is `netlify-site`, build command `npm run build`, publish directory `public` (as configured in `netlify.toml`).
6. Set Render `BASE_URL` and `RP_ID` to the final Netlify hostname and redeploy Render.
7. Test `/api/health`, OTP setup, passkey registration/login, CRUD for each data section, file upload/download/delete, ICS import/export, and provider integrations.

## Provider credentials still required

SMS requires Twilio. Google Drive requires a Google OAuth client and Drive API enabled. Kakao messaging requires a Kakao Developers app and the permitted `talk_message` scope. NEIS requires an API key and school/office codes. These external providers cannot be activated by code alone.

## Important data note

The ZIP did not contain a populated `data/infotype.sqlite` database, so this package cannot migrate personal records that may exist only on another computer or previously deployed Render disk. If you have an old SQLite database with records, back it up and export/import it before switching traffic. Do not delete any existing database or Render disk until verified.

## Validation status

The JavaScript syntax check is run locally by `npm run check`. This environment cannot reach npm or your Supabase account, so dependency installation, live PostgreSQL integration, provider OAuth, SMS, and production deployment have not been verified here. Treat deployment as pending until the live smoke tests pass.
