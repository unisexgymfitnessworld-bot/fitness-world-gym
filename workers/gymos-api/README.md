# Fitness World GymOS Cloudflare Worker API

This Worker is the production backend deployment path for Fitness World GymOS. It talks to Supabase through the REST/Auth APIs and provides the developer console, notification management, and scheduled jobs. The Express server is intended for local development and shares the core member workflows; use this Worker for the full production experience.

## Deploy

1. Login to Cloudflare:

   ```bash
   cd workers/gymos-api
   npx wrangler login
   ```

2. Add Worker secrets. Use the Supabase publishable key for `SUPABASE_ANON_KEY`; use the service role or secret key for `SUPABASE_SERVICE_ROLE_KEY`.

   ```bash
   npx wrangler secret put SUPABASE_ANON_KEY
   npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
   npx wrangler secret put FAST2SMS_API_KEY
   npx wrangler secret put FRONTEND_URLS
   npx wrangler secret put TRAINER_EMAILS
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put OWNER_REPORT_FROM_EMAIL
   npx wrangler secret put WHATSAPP_GATEWAY_TOKEN
   npx wrangler secret put GYM_WORKSPACE_OWNER_USER_ID
   ```

   `FRONTEND_URLS` should be comma-separated:

   ```text
   http://localhost:5173,http://127.0.0.1:5173,https://your-vercel-app.vercel.app
   ```

   `TRAINER_EMAILS` should be the exact comma-separated trainer email allowlist:

   ```text
   vedasaradhiv@gmail.com,fitnessworld@gmail.com,trainer@fitnessworld.in
   ```

   New accounts created from the developer console are authorized by Supabase `app_metadata.role`.

3. Deploy:

   ```bash
   npx wrangler deploy
   ```

4. Set this on Vercel:

   ```text
   VITE_API_BASE_URL=https://fitness-world-gymos-api.<your-subdomain>.workers.dev/api
   ```

5. For self-hosted WhatsApp, save the gateway's published **HTTPS origin** (no URL path) and configure the same private `GATEWAY_TOKEN` as `WHATSAPP_GATEWAY_TOKEN` in GymOS Developer Settings and the Worker secret. Set `GYM_WORKSPACE_OWNER_USER_ID` to the primary owner UUID after linking the two trainer accounts. On the gateway, set `GYMOS_PAYMENT_CLAIM_WEBHOOK_URL` to this Worker's `/api/internal/whatsapp/payment-claim` route. This enables incoming member payment claims; it never marks a payment paid until a trainer verifies and approves it. Keep the gateway's `/data` folder persistent. The Worker rejects non-HTTPS gateway URLs before sending the bearer token; no credential is embedded in source.

## Scheduled Jobs

Cloudflare cron runs in UTC.

- `30 18 * * *` updates expired members at 00:00 Asia/Kolkata.
- `30 3 * * *` sends eligible, consented SMS and/or WhatsApp reminders at 09:00 Asia/Kolkata.
- `*/10 * * * *` dispatches reminders, retries durable outbox entries, and expires reminder work older than its seven-day recovery window.

Unpaid balances receive a consented reminder on membership expiry and a weekly balance reminder starting seven days later. If the Worker or VPS sleeps, the next scheduled run catches up the current weekly reminder through the durable outbox. Old weekly reminder dates are not replayed as a burst.

Monthly paid/balance reports are queued for the last day of each month at 09:00 Asia/Kolkata only after a trainer verifies their own WhatsApp number and enables reports. The expected period is saved with report settings in Supabase, so a Worker or WhatsApp outage does not erase the due month; on recovery, the Worker catches up the saved period and then advances it. WhatsApp retries keep the same gateway idempotency key. Reports use the member balance ledger and receipts; they do not infer payment from a chat message.

The owner report settings are off by default. Each trainer can verify their own destination in Gym settings and then enable reports. WhatsApp is sent from the gym's linked account to those verified trainer numbers. Payment receipts are small PDFs sent through WhatsApp only when the member opted in. The report schedule is not proof of delivery; owners can see the last report's sent, queued, failed, and review-needed counts in Settings. The Resend key and verified sender are used only for incident alerts to the developer address when the gateway is unavailable or disconnected.

Apply migrations in filename order, including `202612300003_payment_claims_and_balance_reminders.sql`, before deploying this Worker version. After creating both trainer accounts, a developer must explicitly link them in Developer Settings. The migration never guesses which two accounts belong to the gym.

The Worker is the scheduler; the WhatsApp gateway does not need a keep-alive ping. If the gateway is temporarily unavailable, reminder work stays in Supabase and resumes on later cron runs. WhatsApp retries reuse the same delivery key, which the gateway persists to prevent duplicate sends.

## Request Limits

Login and trainer SMS send attempts are limited to 10 requests per client IP in a 15-minute window. Developer test notifications are limited to 5 per client IP in the same window. A SQLite-backed Durable Object shares each counter across Worker instances. Wrangler declares the `RATE_LIMITER` binding and `RateLimitDurableObject` export in `wrangler.jsonc`; local `wrangler dev` simulates the binding. The key sent to Cloudflare is a SHA-256 hash of the route scope and Cloudflare-provided client IP; raw IP addresses are not stored in the Durable Object. The window expires through a Durable Object alarm.

The Worker fails closed with HTTP 503 if the limiter binding cannot make a decision. Review [Cloudflare Durable Objects pricing and limits](https://developers.cloudflare.com/workers/platform/pricing/) for the target account and expected traffic before deployment. Deploy with `npx wrangler deploy`, then verify one client receives HTTP 429 and a `Retry-After` header after the configured threshold.
