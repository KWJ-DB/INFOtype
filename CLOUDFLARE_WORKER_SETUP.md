# INFOtype Cloudflare migration — final setup

## What this changes

- The existing Cloudflare Pages site continues to serve the existing frontend at `https://infotype.pages.dev`.
- The existing INFOtype API routes are packaged as a separate Cloudflare Worker named `infotype`, keeping the same URL `https://infotype.502duck.workers.dev`.
- Existing PostgreSQL accounts, user records, tasks, timetables, attendance, sessions, Supabase Storage files and integration tokens remain in the current Supabase project. This deployment does not copy, reset, or migrate existing user data. One small additive metadata table, `public.user_live_state`, stores a per-user live-sync cursor.
- Existing Node scheduler functions are exposed as Cloudflare Cron tasks in Korea time.
- Cross-isolate live sync uses the new `public.user_live_state` cursor table plus local SSE fan-out; visible clients check the cursor every 15 seconds.
- Raspberry Pi home-camera pairing is deliberately excluded. The kiosk's normal API routes are not excluded.
- The black kiosk UI and other visual frontend files are untouched by this migration branch.

## Worker deployment

Run from the repository root:

```bash
npm ci
npm run deploy:worker
```

This uses `wrangler.jsonc` and deploys the Worker named `infotype`.

## One-time Cloudflare dashboard setup

Open **Workers & Pages → infotype → Settings → Variables and Secrets**. Add the existing production values as encrypted **Secrets**, not plain variables:

Required, unless using Hyperdrive for the database:
- `DATABASE_URL` — existing Supabase PostgreSQL session-pooler connection string.

Always required:
- `SESSION_SECRET` — copy the exact current production value. Do not generate a new one.
- `TOKEN_ENCRYPTION_KEY` — copy the exact current production value. Do not regenerate it.
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Add the integration secrets used by the current account:
- `INITIAL_REGISTRATION_SECRET`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`
- `NEIS_API_KEY`, `NL_API_KEY`
- Any other existing production integration credentials that are currently stored as backend environment variables.

The non-secret values `NODE_ENV`, `BASE_URL`, and `RP_ID` are already set in `wrangler.jsonc`. If the current backend uses non-default values, also copy `SUPABASE_STORAGE_BUCKET`, `MAX_UPLOAD_MB`, `ALLOW_ADDITIONAL_USERS`, and `DIRECT_ORIGINS` as plain Worker variables. OAuth redirect URLs default to the Pages origin; set `GOOGLE_REDIRECT_URI`, `GMAIL_REDIRECT_URI`, and `KAKAO_REDIRECT_URI` to the existing Pages callback URLs if they were explicitly configured before. VAPID keys are stored in the existing `app_secrets` database row, so they move with the database and do not need to be recreated.

### Recommended database connection

Cloudflare Hyperdrive is available on Workers Free and has a daily query allowance. Create a Hyperdrive connection using the same Supabase PostgreSQL connection string, then add a Worker binding named exactly `HYPERDRIVE`. The Worker automatically uses `HYPERDRIVE.connectionString` when that binding exists. Alternatively, omit Hyperdrive and add the existing Supabase session-pooler URL as the `DATABASE_URL` secret.

Do not use a Supabase service-role key as a PostgreSQL connection string. They are different credentials.

## Safe cutover order

1. Add the Worker secrets / Hyperdrive binding.
2. Deploy the Worker from the repository root.
3. Open `https://infotype.502duck.workers.dev/api/health`. It must return JSON with `ok: true` and `database: "connected"`.
4. Test sign-in, passkey, task creation/editing, planner, timetable, kiosk attendance, parent view, file upload/download, Google/Kakao integrations and notifications before changing Pages.
5. In the existing Pages project **infotype**, set `BACKEND_ORIGIN` to `https://infotype.502duck.workers.dev` for both Production and Preview, then redeploy Pages.
6. Test `https://infotype.pages.dev/api/health` and verify that browser login cookies/passkeys persist across reloads and on the kiosk.

Do not set `BACKEND_ORIGIN` to the Worker until its own health check is green. The Pages proxy still falls back to the old Render address until that variable is set.

## Cron work moved

The Worker has a minute Cron Trigger and reuses the existing task implementations for Kakao reminders, Green Lamp sync, task monitoring, daily maintenance, morning/supplies reminders, academy-leave notices, weekly parent reports, study-watch notifications, duel checks, and duty-link sync. The Korea-time schedule is covered by `test/cloudflare-schedule.test.js`.

## Important free-plan limits and verification

Workers Free currently has a 100,000-request daily limit and 10 ms CPU per invocation; Hyperdrive Free has a 100,000-query daily limit. Waiting on network/database I/O does not count as CPU, but PDF generation, OCR/answer-key parsing, image rendering, and other CPU-heavy endpoints may exceed the Free CPU cap. Some native/Node integrations also need endpoint-by-endpoint runtime testing.

GitHub Actions did not provide an executed build log for this PR (the failed jobs returned no runner steps), and this environment cannot deploy to the user's Cloudflare account or set encrypted secrets. Therefore this PR is code preparation, not proof of a production-ready or completed cutover. Keep Pages pointed at the previous API until the Worker build, health check, and feature checks pass.

Do **not** run `npm run migrate` as part of Worker deployment. The additive migration `161_cloudflare_live_state.sql` has already been applied to the existing Supabase project and its RLS / public-role restrictions were verified. No production table is dropped and no existing user row is rewritten by this branch.
