# GymOS Architecture and Codebase Analysis

## System map

```text
Trainer browser
  ├─ React/Vite UI ─ Supabase Auth (access token)
  └─ GymOS API (Cloudflare Worker in production; Express alternative locally)
       ├─ verifies the trainer token and trusted role
       ├─ scopes reads/writes to the authenticated trainer
       ├─ calls Supabase REST/Auth and transactional PostgreSQL RPCs
       ├─ calls SMS provider / WhatsApp gateway
       └─ cron: expiry, reminders, and durable monthly owner reports

GymOS MCP (optional local process)
  └─ stdio client → same authenticated Worker API → same trainer's scoped data

Gym WhatsApp linked device
  └─ direct payment-claim messages → persistent gateway SQLite queue → private Worker webhook
       └─ owner-scoped claim table → trainer review → idempotent receipt RPC
```

## Repository map

- `frontend/src/pages/Dashboard.tsx` composes the trainer dashboard, filters, member profile, payment desk, renewal, attendance, messages, reports, and settings.
- `frontend/src/components/members/` contains enrollment/edit, profile, renewal, and list UI. `frontend/src/hooks/useMembers.ts` coordinates remote calls and local preview data. `frontend/src/lib/` contains calculations, validation, API wrappers, and presentation helpers.
- `backend/src/routes/` and `backend/src/services/` form an Express API/service implementation. Services use Supabase and call the same general business operations.
- `workers/gymos-api/src/index.js` is the documented production API implementation. It verifies Supabase identity, validates routes, scopes by the authenticated user, invokes RPCs, and exposes scheduled handlers.
- `whatsapp-gateway/index.js` owns the Baileys WhatsApp session. Its bearer token must remain private. GymOS should proxy status/pairing through an authenticated trainer API.
- `supabase/migrations/` is the canonical ordered database history. It defines members, receipts, renewals, attendance, trainer ownership, settings, WhatsApp sessions, closures, and transactional RPCs/triggers.
- `notification_deliveries` and its claim/finish/list/expiry RPCs track scheduled messages independently by member, channel, reminder type, and original date. Retryable failures use durable backoff, and the Worker catches up for seven days. The WhatsApp gateway persists the outbox delivery UUID in SQLite and deduplicates retries. `notification_message_events` records manual and payment-receipt send outcomes without message bodies or phone numbers; the dashboard shows channel readiness, message totals, and delivery issues.
- `whatsapp_payment_claims` stores deduplicated inbound payment messages; sender matching may preselect one member but never records money. The trainer approval RPC locks the claim and invokes the existing atomic receipt RPC with the claim ID as its idempotency key. The gateway persists webhook work across normal VPS restarts and retries after the Worker returns.
- `balance_overdue` reminders reuse the consent-aware notification outbox. They start seven days after membership expiry and repeat weekly while the current balance remains positive. The Worker catches up only the latest scheduled week after a sleep.
- `trainer_account_provisioning_reservations` uses a database advisory lock and short reservation lease so concurrent developer requests cannot create a third trainer or second developer account through the Worker.
- `trainer_workspace_members` maps the two owner logins to one canonical Fitness World owner ID; the developer account is not mapped. `gym_owner_report_settings`, immutable monthly report snapshots, and a leased delivery outbox support the end-of-month owner report. The report includes member balances and receipt totals, and is sent to both linked owner emails and/or the WhatsApp number configured in Settings. `member_notification_history` merges manual message events with scheduled delivery outcomes for the member profile.
- `docs/` contains deployment and workflow instructions; the PRD, roadmap, API spec, database spec, UX brief, implementation plan, and security review live beside this architecture note.

## Main domain model

`Member` is the current membership snapshot. `PaymentReceipt` is the collection ledger; `RenewalHistory` records prior/current plan transitions; `Attendance` stores visit events; `GymClosure` blocks visit dates for the gym. A member's `balance_amount` is a derived/maintained current balance, while receipts are the evidence of money collected. Do not replace the receipt ledger with a status-only update.

Fitness World has one developer seat and up to three trainer seats in one shared gym workspace. The link table `trainer_workspace_members` maps each trainer to the canonical owner ID without copying gym records. A linked trainer can manage members, payments, attendance, and gym settings. The developer manages account access and provider credentials separately. Adding a trainer to an established workspace checks that the trainer has no separate records requiring review and that a seat is available.

Settings shows the linked trainers and their gym access. Gym-level reminder pauses apply only to scheduled member reminders and cannot override the developer's provider controls. Member consent, trainer due lists, and monthly reports have their own settings. Only linked trainers and the developer can retrieve the shared phone pairing QR or reset the gateway.

Important current invariants represented in code/migrations:

- Tenant ownership is carried as `owner_user_id` and constrained in API/database queries.
- Enrollment may create member + initial receipt atomically.
- Renewal writes the new plan, renewal history, prior-balance carry-forward, and any initial renewal receipt atomically; a unique owner/idempotency key supports replay.
- Later payment writes are locked/atomic and idempotent; receipt amount is applied to opening/current balance separately.
- Attendance RPC/trigger validates ownership and closed dates. Sundays and `gym_closures` reject the visit; membership dates remain unchanged.
- Expiry is a status transition, not a renewal.

## Request and write path

1. Frontend obtains a Supabase access token and sends it as a Bearer token to `VITE_API_BASE_URL`.
2. Production Worker validates the token with Supabase Auth, reads `app_metadata.role`/configured allowlist for privileged access, and derives trainer owner ID from the validated user.
3. Request body is validated before business logic. The trainer's ID comes from authenticated identity, never the normal request body.
4. Reads use trainer-scoped PostgREST filters. State transitions use PostgreSQL RPCs with row locks/transaction semantics and service-role credentials held only by the Worker.
5. UI refreshes/updates after success; retryable operations retain idempotency keys.

## Deliberate boundary: Worker and Express

The project has two API implementations. Production documentation selects the Worker; Express remains the local/alternative runtime. This is an ongoing drift risk: each contract, validation rule, role rule, payment calculation, and deployment migration must be aligned. Keep shared rules in a common package or add contract tests before expanding the Express path. Do not deploy both as independent production authorities without a tested contract/version strategy.

## Known architecture gaps and next improvements

1. **Stage the shared gym workspace.** Apply migrations `202612300001_shared_trainer_workspace.sql` through `202612300003_payment_claims_and_balance_reminders.sql`, link the correct two trainer accounts in Developer Settings, and verify both logins against staging. The workspace migration preserves member, receipt, renewal, closure, consent, and notification records; it refuses idempotency collisions and does not map the developer account.
2. **Make one API contract canonical.** Generate OpenAPI/schema from shared Zod contracts and run the same request/response contract tests against Worker and Express.
3. **Keep the production limiter durable.** Cloudflare Worker login and trainer SMS quotas (10 per 15 minutes) and developer test notifications (5 per 15 minutes) now use a SQLite-backed Durable Object per hashed client-IP/scope key; its state is shared across Worker instances and regions, expires by alarm, and fails closed when the binding is unavailable. Express retains a process-local limiter for local/alternative use only; do not expose that runtime as a horizontally scaled production API.
4. **Add auth/tenant integration tests.** Assert both owner accounts see the same Fitness World workspace while neither can read, mutate, export, or message another gym's data; test developer routes separately.
5. **Finish migration discipline.** The runner now records checksums and applies migrations in order; first adopt the existing project database only after a verified backup/schema review, then test clean install, upgrade, and restore in staging. The runner has no automatic rollback.
6. **Finish observability and backups.** Reminder provider outcomes are persisted and shown to trainers; correlated request IDs, privacy-safe error reporting, cron failure monitoring, restore drills, and retention policy remain.
7. **Resolve date/timezone policy.** Several scheduled rules assume Asia/Kolkata. Persist a gym timezone and test midnight/DST/date-only boundaries before broader region support.
8. **Keep operationally sensitive UI protected.** Developer console, account transfer, WhatsApp pairing QR, diagnostics, and logs must remain authenticated, authorized, and redacted.
9. **Verify outbound and inbound communication in staging.** Configure report email/WhatsApp destinations, the canonical owner UUID, shared gateway token, and inbound webhook URL. Test monthly report delivery to both owners, a deliberately delayed outbox, inbound claim retry after Worker unavailability, and one verified payment approval.

## Runtime configuration

Frontend needs `VITE_SUPABASE_URL`, a publishable key, and `VITE_API_BASE_URL`. `VITE_DEMO_MODE=true` is restricted to local preview/E2E. Worker secrets include Supabase URL/keys, provider credentials, `WHATSAPP_GATEWAY_TOKEN`, and `GYM_WORKSPACE_OWNER_USER_ID`; the gateway needs the matching `GATEWAY_TOKEN` and the Worker's HTTPS claim webhook URL. MCP needs Worker base URL and a trainer access token. See [docs/DATABASE.md](DATABASE.md), [docs/DEPLOYMENT.md](DEPLOYMENT.md), and [docs/SECURITY_REVIEW.md](SECURITY_REVIEW.md).
