# Product Roadmap: MVP to Production

The repository already contains much of the trainer workflow. This roadmap is about verifying it as a dependable product and closing launch gaps, not treating every existing screen as a separate new feature. Durations are proposed elapsed work after the team confirms staffing; they are not calendar commitments.

## Phase 0 — Secure baseline (Week 0–1)

**Milestone:** no accidental preview access, leaked credentials, or public pairing secret.

- [x] Remove hard-coded database credential scripts and replace with environment-only migration runner.
- [x] Remove email-only developer privilege fallback; use trusted role metadata/configuration.
- [x] Protect WhatsApp QR through authenticated gateway/API and constant-time bearer comparison.
- [x] Gate sample records behind explicit `VITE_DEMO_MODE`.
- [ ] Rotate any database credential previously committed in the source archive; inspect Git history/remote and invalidate old value.
- [ ] Confirm production secrets, CORS allowlist, auth signup policy, RLS, and role claims in the actual deployed Supabase/Cloudflare accounts.
- [x] Replace production Worker login/SMS in-memory limits with a shared Durable Object limiter; keep alerting and Express-runtime restrictions in the deployment gate.

**Exit:** security owner signs off tenant isolation, role claims, secret rotation, and recovery access.

## Phase 1 — Core lifecycle proof (Weeks 1–2)

**Milestone:** enrollment → receipt/balance → payment → expiry → trainer-confirmed renewal behaves consistently.

- [x] Add trainer lifecycle specification and preview-mode Playwright coverage scaffold.
- [x] Require payment request keys and detect key reuse with changed financial details in the Worker, Express schema, and new forward migration.
- [x] Apply the migration chain to disposable local PostgreSQL 16; verify payment replay, changed-payload conflict, receipt count/balance, and migration backfill.
- [x] Reject missing workspace owners in member-create and attendance RPCs; add and run rollback-only cross-owner RPC coverage on disposable PostgreSQL.
- [x] Cap provisioned accounts at one developer and two gym owners; prevent silent role changes after account creation.
- [x] Serialize concurrent developer account creation with a short database reservation lease; ambiguous Auth results hold the slot until lease expiry.
- [x] Add a shared Fitness World workspace resolver and explicit two-owner linking/backfill migration; source-level local PostgreSQL verification preserves existing member/payment/renewal/closure/notification data. Staging application and correct account linking remain a release gate.
- [ ] Verify that both owner accounts share members, receipts, attendance, closures, and message status while the developer account stays outside the owner dashboard.
- [x] Add persistent inbound WhatsApp payment claims, dedupe by provider message ID, safely match sender phone, and keep unmatched/ambiguous claims for trainer assignment.
- [x] Require trainer-entered verified payment amount/method/date and use an atomic idempotent receipt write before clearing balance; a message claim alone never marks paid.
- [x] Add owner dashboard approval/rejection queue with one-minute refresh and worker outage queue visibility.
- [x] Add consented weekly open-balance reminders beginning seven days after expiry, with stable weekly keys and latest-slot catch-up after host sleep.
- [x] Add separate SMS/WhatsApp member consent, an owner-scoped notification outbox, retry backoff, seven-day catch-up, safe WhatsApp deduplication, and trainer delivery visibility.
- [x] Add frontend/Express/Worker contract coverage for member consent defaults and payment idempotency requirements.
- [x] Add a member-level SMS/WhatsApp outcome timeline and retryable load state.
- [x] Add a monthly owner report snapshot and durable email/WhatsApp delivery outbox, with last-day 09:00 IST scheduling and catch-up after Worker sleep. Real provider delivery remains a staging gate.
- [ ] Repeat the migration/RPC checks against disposable Supabase staging; confirm RPC signatures against Worker and Express.
- [ ] Set the production Worker owner UUID/shared gateway token and the VPS inbound webhook URL; verify messages are queued while the Worker is unavailable and appear in the shared trainer review queue afterward.
- [ ] Add API integration tests for enrollment and first partial receipt, later payment, renewal replay, payment replay, plan end dates, and closure rejection.
- [ ] Add tenant-isolation and concurrent-submit tests at API/database level.
- [ ] Verify old balance carry-forward and receipt allocation with seeded edge cases.
- [ ] Establish business rule for access after expiry and outstanding dues, then reflect it in UI and server enforcement.

**Exit:** exactly one receipt/renewal per idempotency key and correct balances for the agreed scenario matrix.

## Phase 2 — Trainer UX and daily operations (Weeks 2–4)

**Milestone:** a trainer can complete daily work without interpreting developer terminology or guessing data freshness.

- [ ] Usability walkthrough with 3–5 trainers using add member, log visit, collect payment, follow-up, and renewal tasks.
- [ ] Improve first-run setup for real gym profile, payment methods, closure calendar, and notification settings.
- [x] Rework trainer dashboard hierarchy around memberships, renewals, balances, and today's follow-ups; preserve member management workflows.
- [ ] Verify dashboard metric definitions, ranges, empty states, and unavailable/error states against ledger calculations.
- [ ] Add member search/list pagination and preserve context after profile actions.
- [ ] Review mobile/tablet keyboard and accessibility including reduced motion and screen-reader announcements.
- [ ] Add a full audit trail for corrections, suspensions, deletions, exports, and developer workspace transfer (the current message and payment records are not a complete actor audit).

**Exit:** ≥90% observed task completion without assistance; dashboard money totals reconcile to receipts.

## Phase 3 — Integrations and production operations (Weeks 4–6)

**Milestone:** deployable release with monitored SMS/WhatsApp and recoverable data.

- [ ] Decide canonical API (Worker recommended) and remove/reduce contract drift with shared schemas.
- [x] Persist channel-specific automated-reminder consent and outcomes; retry retryable failures with backoff, deduplicate WhatsApp retries, and preserve uncertain sends for review.
- [x] Show channel status, sent totals, queued reminders, and delivery issues on the trainer dashboard.
- [ ] Validate live SMS/WhatsApp templates, consent capture, provider failure behavior, and WhatsApp reconnect/reset behavior against real provider accounts.
- [x] Add ordered migration discovery, a checksum ledger, per-file transactions, advisory locking, dry-run, and explicit existing-schema adoption.
- [ ] Provide backup schedule, retention, restore procedure, and a tested recovery drill; verify ledger adoption/upgrade on staging.
- [ ] Add structured request IDs and privacy-safe telemetry for auth, writes, provider calls, cron, and database timeouts.
- [ ] Define staged release, rollback, owner escalation, and status page/incident process.
- [ ] Verify deployment from clean staging, seed accounts through secret-backed provisioning, and smoke test before release.

**Exit:** staging evidence recorded for restore, secrets, cron, provider delivery, tenant isolation, and rollback.

## Phase 4 — Scale and product expansion (Weeks 7–12)

**Milestone:** measured product quality supports additional gyms and trainers.

- [ ] Observe success metrics and support tickets; fix the highest-impact friction before new modules.
- [ ] Persist gym timezone, locale, currency, and configurable membership policy.
- [ ] Add audit/event ledger and scalable dashboard aggregation if measured volume requires it.
- [ ] Evaluate multi-branch access, member portal, online payment, and class scheduling as separately scoped PRDs.
- [ ] Pen-test tenant boundaries and review privacy/consent/retention for expanded data use.

**Exit:** reliability and task metrics meet agreed targets for two consecutive review periods.

## Ongoing release gates

- Database migration has been applied and verified before API/frontend rollout.
- Build and typecheck pass; relevant unit/contract/E2E and tenant-security tests pass.
- No unreviewed secrets, critical/high vulnerabilities, or unprotected admin/data routes.
- Monitor/rollback owner and backup/restore state are known.
- Release notes state user-visible changes and required trainer action.
