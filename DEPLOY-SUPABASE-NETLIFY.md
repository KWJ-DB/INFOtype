# INFOtype deployment — Supabase + Render + Netlify

The application is split into three parts:
- **Netlify** serves the existing responsive frontend.
- **Render** runs the Node/Express API, WebAuthn, integrations, scheduled Kakao reminder, and database connection.
- **Supabase** stores PostgreSQL records and private uploaded files.

## A. Supabase (do this first)

1. Open the `infotype` project.
2. Open **SQL Editor → New query**.
3. Open `supabase/migrations/202610170002_postgres_runtime.sql` from this repository, copy all contents into SQL Editor, and press **Run**.
4. Then run `supabase/migrations/202610170003_passkey_only_registration.sql` to add the keyed date-of-birth digest column.
5. Then run `supabase/migrations/202610170004_smart_timetable_integrations.sql` to add recurring timetable records and Google Drive file references.
6. Confirm all migrations finish without errors. They are intended to be rerunnable and do not drop tables.
7. In **Project Settings → API Keys**, copy the Project URL and the server-side secret/service-role key. Keep the secret private.
8. Open **Connect → Connection string**, select the **Session pooler** URI if available. Replace its password placeholder only when entering it into Render.

Do not run the old text-ID schema from previous baseline ZIPs. The authoritative schema for this version is `202610170002_postgres_runtime.sql` and uses UUID IDs to match the existing tables.

## B. GitHub

1. Extract the full ZIP.
2. Create a private GitHub repository.
3. Upload all project files and folders, keeping `netlify.toml`, `render.yaml`, `server.js`, `netlify-site/`, and `supabase/` at their existing paths.
4. Commit the files.

## C. Render API

1. Create a **New Web Service** from the GitHub repository.
2. Build command: `npm install`
3. Start command: `npm start`
4. Add these environment variables in Render (Environment):

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `BASE_URL` | `https://YOUR-SITE.netlify.app` (fill after Netlify site creation) |
| `RP_ID` | `YOUR-SITE.netlify.app` (hostname only, no `https://`) |
| `SESSION_SECRET` | Long random secret, 32+ characters |
| `TOKEN_ENCRYPTION_KEY` | Output of `openssl rand -base64 32` |
| `INITIAL_REGISTRATION_SECRET` | Long random secret used only for the first account setup; never commit it |
| `DATABASE_URL` | Supabase Session Pooler URI |
| `DATABASE_SSL` | `require` |
| `SUPABASE_URL` | `https://PROJECT_REF.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase server-side secret/service-role key |
| `SUPABASE_STORAGE_BUCKET` | `infotype-files` |

Never add the Supabase service-role/secret key to Netlify, frontend JavaScript, or GitHub. If `SESSION_SECRET` or `TOKEN_ENCRYPTION_KEY` is changed after users have signed in or OAuth tokens have been stored, sessions/tokens may become invalid.

The health endpoint `/api/health` now checks the PostgreSQL connection. Wait until Render is live before continuing.

## D. Netlify frontend

1. Create a Netlify site by importing the same GitHub repository.
2. `netlify.toml` configures base directory `netlify-site`, build command `npm run build`, publish directory `public`.
3. Copy the actual Render hostname (for example `infotype-api.onrender.com`).
4. In `netlify.toml`, replace `YOUR-INFOtype-BACKEND.onrender.com` in both proxy targets with that hostname.
5. Commit and push this change; let Netlify redeploy.
6. Copy the Netlify HTTPS URL and update Render `BASE_URL` and `RP_ID` to the final hostname, then redeploy Render.

## E. External services from README

These require credentials and approval from the respective providers; they cannot be activated by Supabase alone:
- **Google Drive:** Google Cloud OAuth client ID/secret, Drive API enabled, `drive.readonly` and `drive.file` consent (re-authorize existing connections after the scope change), redirect URI `https://YOUR-SITE.netlify.app/api/integrations/google/callback` (API proxy forwards to Render).
- **Kakao Talk:** Kakao Developers REST key and callback URI `https://YOUR-SITE.netlify.app/api/integrations/kakao/callback`, plus approved `talk_message` permission.
- **NEIS:** API key, office code, school code, school level/grade/class.
- **Apple Calendar:** no Apple OAuth key; subscribe to the personal ICS URL generated inside INFOtype.

Set `INITIAL_REGISTRATION_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `KAKAO_REST_API_KEY`, `KAKAO_REDIRECT_URI`, and optionally `NEIS_API_KEY` in Render when ready. Generate the registration secret with a password manager or `openssl rand -base64 32`; share it with no one and do not commit it. Once the first account and passkey are registered, the endpoint rejects new accounts.

## F. Live smoke test checklist

- `/api/health` returns `ok: true` and `database: connected`.
- With `INITIAL_REGISTRATION_SECRET` configured and the DOB migration applied, first-time registration creates the account and prompts for a passkey.
- After setup, passkey login works on HTTPS and another new account is rejected.
- Create/edit/delete a task and confirm it remains after a Render redeploy.
- Create a project and project log; create an assessment; create a grade; edit timetable.
- Upload a file, preview/download it, then delete it; confirm objects appear in the private Supabase Storage bucket.
- Import/export `.ics`; subscribe to Apple Calendar.
- Configure and test Google Drive, Kakao Talk, and NEIS separately after provider setup.

## Validation caveat

This package has been syntax-checked locally, but this environment cannot access npm or the user's live Supabase/Render/Netlify accounts. Dependency installation and live integration checks must be performed by the deployment platform. Do not claim provider features are live until their credentials and smoke tests pass.
