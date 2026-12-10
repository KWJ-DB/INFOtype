# INFOtype Cloudflare API Worker

The Pages project serves the existing web build. This Worker runs the existing Express API; it does not create or migrate a database.

## Worker build

- Working directory: repository root
- Build/deploy command: `npm ci && npm run deploy:worker`
- Wrangler config: `wrangler.jsonc`
- Worker name: `infotype` (the existing `infotype.502duck.workers.dev` service)

## Required Worker secrets

Copy the existing production values from the current backend into the Worker **Secrets**. Never commit them:

- `DATABASE_URL` — existing Supabase PostgreSQL connection string (prefer the Supabase session pooler for direct Worker TCP; alternatively attach a Cloudflare Hyperdrive binding named `HYPERDRIVE`)
- `SESSION_SECRET`
- `TOKEN_ENCRYPTION_KEY`
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Also copy whichever integrations are in use: `INITIAL_REGISTRATION_SECRET`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GMAIL_REDIRECT_URI`, `KAKAO_REST_API_KEY`, `KAKAO_CLIENT_SECRET`, `KAKAO_REDIRECT_URI`, `NEIS_API_KEY`, `NL_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, and any other existing production integration settings.

Non-secret production values are in `wrangler.jsonc`: `NODE_ENV`, `BASE_URL`, and `RP_ID`.

## Database and data safety

- Keep the existing Supabase project and PostgreSQL database.
- Do **not** run `npm run migrate` as part of Worker deployment. Existing production tables and user data are reused.
- The Worker reads the existing database connection through `DATABASE_URL`; if a Hyperdrive binding named `HYPERDRIVE` is attached, it uses that binding's connection string instead.
- File storage continues to use the existing private Supabase Storage bucket.

## Pages cutover

After the Worker is deployed and `https://infotype.502duck.workers.dev/api/health` reports a connected database, set the existing Pages project's `BACKEND_ORIGIN` environment variable to `https://infotype.502duck.workers.dev`. Keep the Pages project's build output and site domain unchanged.

Do not cut Pages traffic over before the Worker health check passes.

## Runtime caveats to verify before production cutover

- Cloudflare Workers Free is limited to 100,000 requests/day and 10 ms CPU per invocation. A route that exceeds the CPU limit can fail even when database/network time is low.
- The existing in-process live-event map and Node cron jobs are not a durable cross-isolate scheduler. The Worker HTTP runtime scaffold does not yet replace all scheduled jobs or guarantee cross-isolate SSE delivery. Keep the old backend available until those behaviors are moved to Cloudflare Cron/Realtime and tested.
- OAuth callback URLs must continue to use the existing `https://infotype.pages.dev/api/integrations/.../callback` origins.
