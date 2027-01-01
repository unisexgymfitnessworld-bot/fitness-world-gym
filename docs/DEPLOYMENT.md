# Fitness World GymOS — Production Deployment Checklist & Handbook

This document lists the step-by-step production checklist and handover procedures for the **Fitness World GymOS** application.

---

## 1. Production URL Checklist

Update these placeholders once the production environments are provisioned:

- **Frontend URL (Vercel)**: `https://fitness-world-gymos.vercel.app`
- **Backend URL (Cloudflare Worker)**: `https://fitness-world-gymos-api.unisexgymfitnessworld.workers.dev`
- **Database Dashboard (Supabase)**: `https://supabase.com/dashboard/project/anlkjdlixiwespogdozf`

---

## 2. Step-by-Step Deployment Steps

### Phase A: Supabase Setup (Database & Auth)
1. **Create Project**: Sign in to [supabase.com](https://supabase.com) and create a new project.
2. **Execute Migrations**: Run every SQL file in `supabase/migrations` in filename order. This creates the member, payment, renewal, and attendance schema, including the atomic renewal, receipt, check-in, dashboard activity, and payment idempotency operations required by the API.
3. **Copy Secrets**: Retrieve the following from **Settings** → **API**:
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (Keep secure)

### Phase A.1: Supabase Auth Security Settings
1. In Supabase Dashboard, open **Authentication** → **Sign In / Providers**.
2. Disable public signups unless the client explicitly needs self-registration.
3. Open **Authentication** → **Security** or **Password protection**.
4. Enable leaked password protection.
5. Keep trainer account passwords unique and rotate them before handover.

### Phase B: Backend Setup on Cloudflare Workers (No Card REST API)
1. **Login to Cloudflare**:
   ```bash
   cd workers/gymos-api
   npx wrangler login
   ```
2. **Add Worker Secrets**:
   ```bash
   npx wrangler secret put SUPABASE_ANON_KEY
   npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
   npx wrangler secret put SMS_CREDENTIALS_KEY
   npx wrangler secret put FRONTEND_URLS
   npx wrangler secret put TRAINER_EMAILS
   npx wrangler secret put WHATSAPP_GATEWAY_TOKEN
   npx wrangler secret put GYM_WORKSPACE_OWNER_USER_ID
   ```
   Set `FRONTEND_URLS` to a comma-separated list, for example:
   ```text
   http://localhost:5173,http://127.0.0.1:5173,https://your-app.vercel.app
   ```
   Set `TRAINER_EMAILS` to the exact trainer allowlist:
   ```text
   vedasaradhiv@gmail.com,fitnessworld@gmail.com,trainer@fitnessworld.in
   ```
   Accounts created later from the developer console are authorized by Supabase `app_metadata.role`. Developer accounts see the system health console only; trainer accounts see isolated gym member data.
3. **Deploy Worker**:
   ```bash
   npx wrangler deploy
   ```
4. **Verify Health**:
   Open `https://fitness-world-gymos-api.your-subdomain.workers.dev/health`.
5. **Seed Trainer Accounts**:
   Run the seed script locally after adding the Supabase secrets and strong trainer passwords:
   ```bash
   SUPABASE_URL="your-url" \
   SUPABASE_SERVICE_ROLE_KEY="your-key" \
   TRAINER_SEED_ACCOUNTS="vedasaradhiv@gmail.com:strong-password-here:developer,fitnessworld@gmail.com:strong-password-here:trainer,trainer@fitnessworld.in:strong-password-here:trainer" \
   npm run seed:trainers
   ```
   Use unique passwords with at least 12 characters. Do not use shared demo passwords in production. The developer account is labeled with developer metadata, while the other two are trainer accounts.

### Phase C: Frontend Setup on Vercel
1. **Connect Repo**: Import the repository on [vercel.com](https://vercel.com).
2. **Configure App settings**:
   - Framework Preset: `Vite`
   - Root Directory: `frontend`
3. **Define Environment Variables**:
   - `VITE_SUPABASE_URL=https://your-project.supabase.co`
   - `VITE_SUPABASE_PUBLISHABLE_KEY=your-publishable-key`
   - `VITE_API_BASE_URL=https://fitness-world-gymos-api.your-subdomain.workers.dev/api`
4. **Add Supabase Redirect URL for password reset**:
   - Open Supabase Dashboard -> Auth -> URL Configuration.
   - Add `https://your-vercel-app.vercel.app/reset-password` to allowed redirect URLs.
   - Keep local development redirect too if needed: `http://localhost:5173/reset-password`.
5. **Deploy**: Build and verify.

### Incremental release order

This source archive uses different filenames for some previously applied migrations. Prepare hosted releases with `node tools/prepare-hosted-release.mjs <pending_migration.sql>`. It fetches the recorded migration files into a separate local directory and shows which files would be applied. Run the production push from that directory after testing the pending migrations and verifying a backup. Keep the existing migration records intact.

For the trainer workflow fixes, apply migrations `202612300004` through `202612300007` in order, then deploy the Worker, then the frontend. Keep WhatsApp dispatch paused until the self-hosted gateway uses persistent storage and its recovery has been tested. Historical payments retain their original ledger entries. WhatsApp receipt consent defaults to off and only new receipts can enter the delivery queue.

For releases that change API/database contracts, apply Supabase migrations first, publish and deploy the WhatsApp gateway image, deploy the Cloudflare Worker second, and deploy the frontend last. For WhatsApp payment claims, use the same private token for gateway `GATEWAY_TOKEN`, GymOS gateway settings, and Worker `WHATSAPP_GATEWAY_TOKEN`; set Worker `GYM_WORKSPACE_OWNER_USER_ID` to the primary linked trainer UUID; and set the gateway `GYMOS_PAYMENT_CLAIM_WEBHOOK_URL` to the Worker's `/api/internal/whatsapp/payment-claim` URL. Never put the service role key in the gateway. Deploy migration `202612300003_payment_claims_and_balance_reminders.sql` before the Worker and UI.

---

## 3. Scheduling and Message Recovery

The WhatsApp gateway should run as an Altare Always Free Docker App with `/data` configured as its persistent data folder. InstaBox Free is not suitable for this always-on connection: it pauses on inactivity and imposes maximum-run cooldowns. A Worker ping cannot bypass those limits. See [whatsapp-gateway/README.md](../whatsapp-gateway/README.md) for the Altare image and app configuration.

Cloudflare Worker Cron owns reminder timing and outbox recovery:

   - `30 18 * * *` updates expired members at 00:00 Asia/Kolkata.
   - `30 3 * * *` sends eligible, consented SMS and/or WhatsApp reminders at 09:00 Asia/Kolkata.
   - `*/10 * * * *` retries queued reminders and catches up missed reminders for seven days. It also checks the VPS gateway health every ten minutes and emails the developer and trainers after two consecutive unavailable or disconnected checks. A reachable VPS reporting less than 1,024 MiB free gets a developer email warning, deduplicated to one per day.

Weekly overdue-balance reminders start seven days after the applicable plan expiry. After a renewal, a positive carried balance can qualify from the previous plan's recorded expiry. Once the owner records enough payment to clear the carried balance, a current plan balance qualifies from its own expiry. The message asks the member to check with the trainer and leaves the exact amount in the gym ledger.

The outbox uses retryable backoff and records terminal failures or uncertain outcomes for trainer review. The WhatsApp gateway receives the delivery ID as a deduplication key. This protects retries after a timeout or app restart; it cannot override a WhatsApp logout or claim delivery when the provider result is uncertain.

**UptimeRobot:**
   - The public website monitor `https://fitness-world-gymos.vercel.app/` is active with a five-minute interval. Its developer alert contact still needs confirmation in UptimeRobot Alert Contacts.
   - A separate Worker monitor has not yet been created. If needed, add an HTTP(s) monitor for `https://fitness-world-gymos-api.unisexgymfitnessworld.workers.dev/health` and select the developer email as an alert contact.

The website monitor does not report Worker availability. It is separate from the ten-minute Worker check that monitors the VPS gateway and disk. Keep encrypted off-platform backups of `/data/auth.sqlite` and test recovery before relying on the linked account.

---

## 4. SMSGate setup

GymOS uses **SMSGate** for the gym's SMS provider. A trainer saves the SMSGate username, password, and device ID under **SMS & status → SMSGate connection**. The API encrypts the saved credentials and does not return the password in its response. Set `SMS_CREDENTIALS_KEY` as a Worker secret to use a dedicated encryption key; if it is absent, the API uses the configured Supabase service-role secret as the encryption key.

No live SMS delivery is confirmed by code or configuration alone. The gym needs valid SMSGate credentials, an available device, and member consent for SMS reminders. Provider acceptance does not prove that the member received or read a message. Check the SMSGate account's own balance and device state when configuring it; do not use Fast2SMS instructions for this app's configured SMSGate path.
