# INFOtype Cloudflare migration — final setup

## What this changes

- The existing Cloudflare Pages site continues to serve the existing frontend at `https://infotype.pages.dev`.
- The existing INFOtype API routes are packaged as a separate Cloudflare Worker named `infotype`, keeping the same URL `https://infotype.502duck.workers.dev`.
- Existing PostgreSQL accounts, user records, tasks, timetables, attendance, sessions, Supabase Storage files and integration tokens remain in the current Supabase project. This deployment does not copy, reset, or migrate existing user data. Two additive internal metadata tables are used: `public.user_live_state` (cross-device change cursor) and `public.runtime_locks` (short-lived task-placement and kiosk-seat mutex leases). Both migrations are applied to the existing Supabase project.
- Existing Node scheduler functions are exposed as Cloudflare Cron tasks in Korea time.
- Cross-isolate live sync uses the new `public.user_live_state` cursor table; general active views check it every 15 seconds and parent/kiosk seat views use a five-second long-poll against the same shared cursor. The Worker disables long-lived SSE to avoid keeping an invocation alive; the existing Node backend keeps its original SSE and in-memory seat bus behavior.
- Raspberry Pi home-camera pairing is deliberately excluded. The kiosk's normal API routes are not excluded.
- The black kiosk UI and other visual frontend files are untouched by this migration branch.

## Worker deployment

For the existing Worker Git integration, use repository root (`/`) as the working directory, `npm ci` as the build command, and `npm run deploy:worker` as the deploy command. The equivalent manual commands from the repository root are:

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

Copy these additional values from the current Render service exactly as configured:
- `INITIAL_REGISTRATION_SECRET`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`
- `GEMINI_API_KEY`

Also copy `ALLOW_ADDITIONAL_USERS` as a plain variable if it is currently set. The current Render service's environment-variable audit found these keys; no NEIS or National Library API keys are currently configured there.

The non-secret values `NODE_ENV`, `BASE_URL`, and `RP_ID` are already set in `wrangler.jsonc`. Copy the current `ALLOW_ADDITIONAL_USERS` value as a plain variable if it is configured on Render. The current Render environment audit also found `DATABASE_SSL`; retain it only when connecting directly through `DATABASE_URL` (it is ignored when Hyperdrive is attached). `DATABASE_POOL_MAX` is intentionally not copied: the Worker uses a fixed short-lived pool size appropriate for Hyperdrive. OAuth redirect URLs default to the Pages origin; custom redirect URLs were not present in the Render environment audit. VAPID keys are stored in the existing `app_secrets` database row, so they move with the database and do not need to be recreated.

### Recommended database connection

Cloudflare Hyperdrive is included on Workers Free and has a 100,000-query daily allowance. Create it from the repository root using the existing Supabase PostgreSQL connection string, **with query caching disabled** and an origin connection limit of 10 (leaves headroom under Supabase's current session-pooler connection cap):

```bash
npx wrangler login
npx wrangler hyperdrive create infotype-supabase --connection-string='<EXISTING_RENDER_DATABASE_URL>' --origin-connection-limit=10 --caching-disabled --binding=HYPERDRIVE --update-config
```

Do not paste the database URL into ChatGPT or commit it. The command writes the generated Hyperdrive ID into `wrangler.jsonc` automatically. Review and commit that change before deploying.

The same settings can be created in the Cloudflare dashboard: set origin connection limit to 10, disable query caching, and use the binding name `HYPERDRIVE`; then add the generated ID in `wrangler.jsonc`.

The Worker automatically uses `HYPERDRIVE.connectionString`. **Keep Hyperdrive query caching disabled.** Its default is a 60-second cache plus a 15-second stale-while-revalidate window; it does not invalidate cached reads after writes, which is not acceptable for INFOtype's attendance, sessions, planner, and kiosk status. The connection pool and connection setup acceleration still work when query caching is disabled. Alternatively, skip Hyperdrive and add the existing Supabase PostgreSQL URL as the encrypted `DATABASE_URL` secret. The Worker creates a short-lived `pg.Pool` per Express request/Cron invocation and uses expiring Postgres lease rows instead of session advisory locks for the task-placement and kiosk-seat critical sections.

Do not use a Supabase service-role key as a PostgreSQL connection string. They are different credentials.

## Safe cutover order

1. Create Hyperdrive with `--caching-disabled` and `--origin-connection-limit=10`; copy its ID into `wrangler.jsonc` as shown above and keep the binding name exactly `HYPERDRIVE`. Alternatively use the existing `DATABASE_URL` as an encrypted Worker secret.
2. Add all of the Worker secrets listed above. Keep `SESSION_SECRET` and `TOKEN_ENCRYPTION_KEY` identical to Render.
3. Set `NODE_ENV=production`, `BASE_URL=https://infotype.pages.dev`, and `RP_ID=infotype.pages.dev`.
4. Deploy the Worker from the repository root.
5. Open `https://infotype.502duck.workers.dev/api/health`. It must return JSON with `ok: true` and `database: "connected"`.
6. Test sign-in, passkey, task creation/editing, planner, timetable, kiosk attendance, parent view, file upload/download, Google/Kakao/Gemini integrations and notifications before changing Pages.
7. In the existing Pages project **infotype**, set `BACKEND_ORIGIN` to `https://infotype.502duck.workers.dev` for both Production and Preview, then redeploy Pages.
8. Test `https://infotype.pages.dev/api/health` and verify that browser login cookies/passkeys persist across reloads and on the kiosk.

Do not set `BACKEND_ORIGIN` to the Worker until its own health check is green. The Pages proxy still falls back to the old Render address until that variable is set.

## Cron work moved

The Worker uses three Cron Triggers to split work and stay within the Free account's Cron allowance: `* * * * *` for minute-level reminders/attendance, `*/5 * * * *` for task monitoring, and `*/10 * * * *` for duty-link synchronization. The scheduled handler uses `controller.cron` to dispatch only the matching job group and a shared expiring DB lease to prevent overlapping executions. It reuses the existing task implementations for Kakao reminders, Green Lamp sync, daily maintenance, morning/supplies reminders, academy-leave notices, weekly parent reports, study-watch notifications, duel checks, task monitoring, duty-link sync, and the kiosk's 3-minute away-notice check. Kiosk away notices are persisted in `kiosk_seat` and checked by Cron; they do not rely on a Worker `setTimeout` surviving after the request ends. The Korea-time schedule is covered by `test/cloudflare-schedule.test.js`.

## Important free-plan limits and verification

Workers Free currently has a 100,000-request daily limit and 10 ms CPU per HTTP request **and per Cron invocation**; a Cron invocation can run for up to 15 minutes of wall time, but that does not increase its 10 ms CPU budget. Free accounts can configure up to five Cron Triggers account-wide, so these three triggers use three of that account allowance. Hyperdrive Free has a 100,000-query daily limit. Waiting on network/database I/O does not count as CPU, but PDF generation, OCR/answer-key parsing, image rendering, and other CPU-heavy endpoints may exceed the Free CPU cap. Some native/Node integrations also need endpoint-by-endpoint runtime testing.

GitHub Actions did not provide an executed build log for this PR (the failed jobs returned no runner steps), and this environment cannot deploy to the user's Cloudflare account or set encrypted secrets. Therefore this PR is code preparation, not proof of a production-ready or completed cutover. Keep Pages pointed at the previous API until the Worker build, health check, and feature checks pass.

Do **not** run `npm run migrate` as part of Worker deployment. The additive migrations `161_cloudflare_live_state.sql` and `162_cloudflare_runtime_locks.sql` have already been applied to the existing Supabase project. Both tables have RLS enabled, and `anon` / `authenticated` have no table privileges. The existing `postgres` backend role has SELECT/INSERT/UPDATE/DELETE privileges on both; verified against the current project. No production table is dropped and no existing user row is rewritten by this branch.
