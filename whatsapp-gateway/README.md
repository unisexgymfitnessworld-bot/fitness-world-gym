# Fitness World WhatsApp Gateway

This service runs only the WhatsApp connection. GymOS stays on the existing Cloudflare Worker, Supabase, and frontend hosting.

Fitness World's live gateway runs on an Altare free Node.js 22 server. The private Docker registry required additional account verification, so the gateway source and lockfile were uploaded directly to the Altare server instead. The startup command installs the locked dependencies and runs [the Altare launcher](deploy/altare-start.js) from the server's persistent home directory. The launcher loads the private gateway settings, uses Altare's allocated port, and keeps WhatsApp credentials and delivery records in `data/auth.sqlite`. Leave this directory in place when updating the application files. Use the assigned HTTPS address in GymOS.

## Recommended free host: Altare Docker App

Use **Altare Always Free App Hosting** for this gateway. It is app hosting rather than a VPS, but it has the right shape for this one small, always-on process: the app start command stays running, Docker Apps support a persistent data folder, and the app gets an HTTPS URL. The free plan has no uptime SLA, so an outage is still possible.

The Fitness World Altare console screenshot showed **one app slot**, **4 GiB memory**, **125% CPU**, and **15 GiB disk**. Altare’s public plan pages may show different resource totals as the plan changes; use the limits displayed in your own console. Assign only what this gateway needs, and leave headroom for startup and WhatsApp reconnects.

Altare describes its [app workers](https://altare.gg/en/solutions/background-workers) as running without idle sleep. InstaBox Free [pauses idle machines after 30 minutes](https://instabox.sh/blog/instabox-pricing), and its [terms](https://instabox.sh/terms) prohibit artificial activity to keep a free machine awake.

## Build and publish the image

Altare Docker Apps run `linux/amd64` images. Build and publish this folder to a private container registry such as GitHub Container Registry from a machine with Docker Buildx:

```sh
docker buildx build \
  --platform linux/amd64 \
  --tag ghcr.io/<your-github-account>/fitness-world-whatsapp-gateway:1.4.1 \
  --push \
  whatsapp-gateway
```

Use a private registry token with read-only package access when you add the image to Altare. Do not commit registry tokens, the gateway token, or WhatsApp session files to the source repository.

## Create the Altare app

In Altare Console → Apps → New app → Docker image:

1. Enter the published image and registry credentials.
2. Set the app port to `8000`.
3. Set the persistent **Data folder** to `/data`.
4. Add these encrypted app variables:

   | Variable | Value |
   | --- | --- |
   | `PORT` | `8000` |
   | `GATEWAY_TOKEN` | The token already configured on the GymOS Worker |
   | `GYMOS_PAYMENT_CLAIM_WEBHOOK_URL` | Worker's `/api/internal/whatsapp/payment-claim` HTTPS URL |
   | `AUTH_DB_PATH` | `/data/auth.sqlite` |
   | `DELIVERY_DB_PATH` | `/data/auth.sqlite` |
   | `LEGACY_AUTH_DIR` | `/app/auth_info` |
   | `LOG_LEVEL` | `info` |

The auth database and idempotency ledger share the same SQLite file so the existing encrypted auth backup also preserves message-deduplication records. Altare gives the app an HTTPS address; use that address in GymOS. Do not put Supabase service-role credentials on Altare.

For Fitness World’s existing deployment, copy the token and webhook URL from the private gateway settings prepared at release. For a fresh deployment, generate one token and use it in both the Worker and gateway. After the app starts, use `/healthz` to check the process and `/readyz` to check WhatsApp readiness.

## Connect GymOS and pair WhatsApp

In the GymOS Developer Settings, choose the self-hosted WhatsApp provider and set the HTTPS URL and matching `GATEWAY_TOKEN`. Open the trainer’s WhatsApp settings and scan the QR from WhatsApp → Linked devices.

The gateway stores the linked session, outbound delivery deduplication ledger, and inbound claim retry queue in `/data/auth.sqlite`. It opens the ledger after the auth store's first-run migration, so it cannot make a legacy session look like an existing auth database. Encrypted auth backups preserve both delivery ledgers. `/status` shows a count of pending inbound payment messages. Ordinary restarts and temporary WhatsApp server errors reuse the saved session. A confirmed logout or an operator-requested pairing reset clears the linking credentials and keeps both ledgers. WhatsApp can revoke the linked device, in which case an owner must scan a new QR. For business messaging without a WhatsApp Web session, consider the official WhatsApp Business Platform.

## Reminder delivery and recovery

Cloudflare Worker cron remains the scheduler. It checks due reminders every 10 minutes, records each channel’s delivery in Supabase, and retries eligible reminders with durable backoff. It catches up reminders for up to seven days after their scheduled date. Each automated WhatsApp reminder sends its stable database delivery ID to this gateway; the gateway records that ID before sending and returns the previous result on a retry instead of sending the same reminder twice.

This gives safe recovery for a sleeping or briefly unavailable gateway. It cannot make the external WhatsApp service exactly-once: if the gateway or WhatsApp loses power while a send is in flight, the result may be uncertain. GymOS keeps that item visible for trainer review instead of silently claiming it was delivered or blindly duplicating it.

Incoming direct WhatsApp payment claims are saved to the persistent queue before resolving the sender or contacting the Worker. The gateway checks the alternate phone JID and then Baileys' saved phone mapping. If a linked-device identifier has no verified phone mapping yet, its claim stays queued across restarts. Mapping updates and reconnections wake these records; unresolved identities are never guessed from their digits. A mapping that never arrives still requires checking the original message in WhatsApp. The gateway retries the authenticated Worker webhook with the same verified provider message ID until GymOS accepts it. The Worker deduplicates claim IDs, may match one unique sender phone, and shows the message in the trainer review queue. The trainer verifies the money and enters the amount before GymOS records a receipt.

## Backups and updates

Keep the `/data` folder persistent across deploys. Use Altare’s app backup/snapshot controls before changing the image, and keep an encrypted off-platform copy of the SQLite auth database, which also contains the reminder deduplication ledger:

```sh
AUTH_BACKUP_KEY=<64-hex-character-key> npm run backup:auth
```

Keep the key in a password manager, separate from the encrypted file. The backup script needs read access to `/data/auth.sqlite` and writes the encrypted artifact to `/data/backups`. Do not delete the old image or `/data` until the new app reports a healthy process and GymOS reports WhatsApp connected. Never run two gateway processes linked to the same WhatsApp account.

After pairing, send a controlled payment claim and verify it reaches the review queue. Restart the app, confirm `/readyz` returns HTTP 200 without another QR scan, then place a test reminder in the queue with the gateway stopped and confirm it resumes once after the app starts. Use an external monitor to alert on persistent `/readyz` failures. A pairing-required status should prompt an owner to check the connection, since restarting alone cannot renew authorization.

## Endpoints

| Endpoint | Method | Access | Purpose |
| --- | --- | --- | --- |
| `/healthz` | GET | Public | Process health for hosting checks |
| `/readyz` | GET | Public | WhatsApp connection readiness |
| `/status` | GET | Bearer token | Connection state, QR availability, and process metrics |
| `/qr` | GET | Bearer token | Private QR image for pairing |
| `/send` | POST | Bearer token | Validated WhatsApp text message; automated reminders may include an idempotency key |
| `/reset` | POST | Bearer token | Clears this gateway’s local session and starts pairing again |

## Local build checks

```sh
npm ci
npm run check
npm audit --audit-level=high
docker compose config
docker compose build
```

Baileys is an unofficial WhatsApp Web integration, and its maintainers discourage automated messaging. Keep automated messages low-volume, consent-based, and easy to pause. See the [Baileys disclaimer](https://github.com/WhiskeySockets/Baileys#disclaimer).
