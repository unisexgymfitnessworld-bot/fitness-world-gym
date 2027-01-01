# Security Review

**Scope:** source inspection and local edits for frontend, Express, Cloudflare Worker, Supabase migrations, and WhatsApp gateway. This is not a penetration test; production Cloudflare/Supabase/Vercel settings were not accessible from the source workspace.

The supplied workspace has no `.git` directory, so the review could not inspect commit history or verify whether the removed database credential exists in earlier revisions or external archives. Credential rotation and history/remote review remain required.

## Findings and changes

| Severity | Finding | Status / action |
| --- | --- | --- |
| Critical | A database password was embedded in a migration helper and a database-check script. | Removed the hard-coded helpers, deleted the unsafe data-dump script, and replaced migration execution with `DATABASE_URL` environment input, strict migration discovery, SHA-256 ledger, per-file transaction, advisory lock, and secret-safe errors. **Rotate the exposed database credential and inspect repository history/deployment logs**; deleting source alone does not revoke it. |
| High | Frontend/Worker previously had email-based developer privilege fallback. | Removed email-derived role escalation. Trusted `app_metadata.role` and explicitly configured allowlists are the supported path. Audit account metadata in the real Supabase project. |
| High | Public WhatsApp gateway page served a live QR code, allowing a visitor to link their WhatsApp session. | Public page now omits QR; new `/qr` endpoint requires gateway bearer token, is `no-store`, and Worker proxies QR only after trainer auth. UI displays returned data image and no longer embeds the public gateway page. Verify deployed gateway + Worker are upgraded together. |
| High | If auth/API env was missing, local sign-in could silently enter sample-data mode. | Added explicit `VITE_DEMO_MODE=true` gate and clear preview notice. Missing production auth/API config now fails closed. Ensure production sets it false/omits it and deploys required auth/API vars. |
| Resolved for production Worker | Login and SMS limits previously used process-local maps. | Worker now uses a SQLite-backed Durable Object with hashed IP/scope names, a 10-request/15-minute window for login and trainer SMS, and a 5-request/15-minute window for developer test notifications. It returns `Retry-After`, clears windows by alarm, and fails closed with 503 if protection is unavailable. Express still has an in-memory limiter and remains local/alternative only. Cloudflare Durable Object costs/limits must be reviewed for the target account. |
| Resolved in source; migration pending | Payment idempotency replay checked only the member ID, so a reused key with a different amount/date/method could be mistaken for a successful retry. | Added a payload fingerprint and conflict check in migration `202612260001_payment_idempotency_payload.sql`; APIs now require a UUID key and return HTTP 409 when financial details differ. Apply and verify the migration on staging before rollout. |
| Resolved in source; migration pending | Two service-role RPCs accepted a null trainer ID, allowing accidental ownerless member creation or attendance on an ownerless record. | Migration `202612270001_require_rpc_owner_context.sql` now rejects missing workspace owner context and uses strict owner equality for attendance. A rollback-only PostgreSQL check exercises tenant boundaries across attendance, payment, renewal, and dashboard totals. Apply and verify on staging before rollout. |
| Resolved in source; migrations/provider rollout pending | Scheduled messages lacked durable recovery after a gateway outage, missed cron date, or three failed attempts; WhatsApp retry could duplicate a send after a lost response. | `202612290001_notification_delivery_recovery.sql` adds seven-day catch-up, retryable backoff, stale-item expiry, manual outcome logging, and owner-scoped message totals. Gateway `1.4.0` persists the reminder UUID in SQLite and returns prior results on retries. Ambiguous results remain for trainer review. Apply migration and deploy matching gateway/Worker before relying on it. |
| Resolved in source; migration and staging verification pending | Incoming WhatsApp “paid” messages had no safe intake path and account provisioning used a check-then-create cap. | Migration `202612300003_payment_claims_and_balance_reminders.sql` adds unique owner/message claims, exact-one phone pre-match, trainer-only approval/rejection RPCs that call the atomic receipt operation, and a reservation/advisory lock for the 1 developer + 2 trainer cap. Gateway-to-Worker intake uses the strong shared bearer secret, 4 KB streamed body limit, persistent local queue, and no message-body logging. Verify token equality, RLS/grants, both trainer accounts, and actual webhook delivery in staging. |
| Medium | Worker and Express duplicate routes and business validation. | Documented contract drift risk. Worker is current production path; add shared contracts and cross-runtime integration tests or retire unused Express production path. |
| Resolved in source; staging gate remains | Migration runner could re-run migrations and could not detect edited or missing SQL. | Added ordered discovery, a private SHA-256 ledger, checksum/gap validation, advisory locking, per-migration transactions, dry-run, and explicit baseline adoption for already-migrated databases. No automatic rollback; staging/upgrade verification and backup restore remain required. |
| Resolved | Dependency audit found 12 advisories, including critical dev/runtime toolchain issues. | Updated affected direct dependencies and applied compatible transitive fixes. `npm audit` now reports zero vulnerabilities; rerun after every lockfile change. |
| Medium | Existing `.env.example` and deployment docs contain sample trainer emails and illustrate provisioning commands. | Treat them as placeholders only. Confirm allowed users in production; keep password/token/DB URL values in secret storage. The frontend build must never receive service-role or gateway secrets. |

## Security controls to verify before production

### Authentication and authorization

- Supabase JWT verification must be performed server-side on every private route.
- Trainer and developer role claims must be set only by a trusted admin/service-role action; test changing user-editable metadata cannot escalate access.
- Trainer ID is derived from the verified JWT. Every list, detail, mutation, export, and RPC is scoped to that identity.
- Disable public signups unless required; use strong unique trainer credentials, MFA where supported, and account recovery policy.
- Add shared-workspace integration tests for both Fitness World owner accounts; confirm the developer role cannot enter the owner dashboard and neither owner can access another gym's data.

### Secrets and integrations

- Rotate the DB credential previously present in source and search Git history, branches, archives, build logs, and CI variables.
- Keep `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, Fast2SMS token, and WhatsApp gateway token only in server secrets.
- QR, session files, and session backups are account-linking credentials: no public URL, browser cache, logs, analytics, or screenshots.
- `GYM_WORKSPACE_OWNER_USER_ID`, `WHATSAPP_GATEWAY_TOKEN`, and gateway `GATEWAY_TOKEN` must be configured consistently. Only the Worker gets Supabase service-role access. Incoming claim text is personal data; inspect the retention policy and restrict database export access.
- Use timeouts, bounded response sizes, retry budgets, and provider-specific rate limits on outgoing messages.
- Remember that WhatsApp session continuity is not guaranteed by Baileys or hosting. Gateway `/data` persistence protects against app restart; it cannot prevent a WhatsApp logout or guarantee provider delivery.

### Input and data

- Validate shape, enums, ranges, dates, URLs, IDs, and message lengths at API boundary. Never trust client-computed balances.
- Use parameterized query APIs; sanitize PostgREST `or` filters, search patterns, and log fields.
- Limit JSON/body size and uploaded image size/type; do not accept arbitrary remote URLs as avatars without a safe fetch policy.
- Minimize health and contact details in logs, exports, notifications, and MCP tool results; document retention and deletion.

### Platform/deployment

- Enforce HTTPS; configure exact CORS origins; do not wildcard credentialed requests.
- Set secure headers, CSP appropriate for Vite assets, HSTS at hosting edge, and cookie/session settings if auth changes.
- Add abuse monitoring and assess rate limits for any new public or paid-provider routes; login, trainer SMS, and developer test notifications are rate limited in the production Worker. Express still uses process-local limits and must not be horizontally scaled as a public production API.
- Pin/review dependency updates and run vulnerability scans; remediate high/critical findings, especially auth/network packages.
- Back up Supabase data, test restore, restrict dashboard/SQL access, and audit service-role use.

## Verification checklist

- [ ] Rotate previously exposed DB credential; verify old credential no longer authenticates.
- [x] Run the frontend with auth/API configuration absent and demo mode off; sign-in remains on the login page and returns a configuration error.
- [x] Test the Worker Durable Object limiter for window enforcement, reset, hashed keys, invalid policies, and fail-closed binding errors (`npm run test:worker`).
- [x] Confirm Wrangler accepts the Durable Object binding/export and SQLite storage configuration (`npx wrangler deploy --dry-run` from `workers/gymos-api`).
- [x] Require payment idempotency keys and return a conflict when a key is reused for different financial details.
- [x] Apply the full migration sequence to a disposable local PostgreSQL 16 database; verify same-key replay, changed-amount conflict, one-receipt balance, and legacy-key backfill.
- [ ] Repeat the payment RPC checks on staging before deploying the migration.
- [x] Apply the full migration sequence to disposable PostgreSQL 16 and run `supabase/tests/ownership_rpc.sql`; null owner context is rejected and Trainer B cannot create attendance, collect payment, renew, or read Trainer A's payment totals.
- [x] Apply the full migration sequence to a fresh disposable PostgreSQL 16 database; run reminder checks for consent auditing, direct table privilege denial, cross-owner issue isolation, dedupe, retries, and ambiguous no-resend.
- [ ] Repeat shared-workspace checks in disposable Supabase staging and through authenticated API requests for both owner accounts.
- [x] Verify the migration runner applies the ordered chain once, reports a clean second run, previews without writes, and rejects checksum drift on disposable local PostgreSQL.
- [ ] Review actual Supabase users and trusted `app_metadata.role`; remove unknown/developer accounts.
- [ ] Run automated cross-tenant tests against staging, including raw UUID and pagination/filter cases.
- [ ] Request public gateway `/` and confirm no QR/session data; request `/qr` without token and confirm 401; authenticated trainer path works.
- [ ] Confirm frontend bundle contains no service-role, database, Fast2SMS, WhatsApp token, or session material.
- [ ] Verify log redaction for failed auth, payments, QR, SMS, and account transfer.
- [x] Run dependency audit after dependency installation; the current lockfile reports zero vulnerabilities. Rerun on dependency changes.
- [ ] Verify backup restore and key rotation procedures.

## What was not verified

No deployed account or production environment was inspected. No actual secret was rotated, no migration was applied, and no provider message was sent. Local security edits must be deployed and smoke-tested before they protect the running application.
