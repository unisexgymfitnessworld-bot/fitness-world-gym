# Codebase Drift and Release Readiness Registry

Last reviewed: 2026-12-30. This is a source review and local implementation record, not a production security audit or staging sign-off.

## Findings

| Finding | Files | Type | Severity | Status |
|---|---|---|---|---|
| Automated reminder delivery previously had no durable per-channel outcome | Worker, `202612280001_reminder_delivery_outbox.sql`, `REMINDER_DELIVERY.md` | State/retry gap | Moderate | Fixed in source; staging migration/provider verification pending |
| Worker and Express duplicate API/business rules | Worker, `backend/src/`, `tests/api-contracts/` | Duplicate responsibility | Moderate | Partial: member consent and payment contracts covered; shared schemas and lifecycle parity remain open |
| Trainer could not review, acknowledge, or clear failed/ambiguous scheduled-message outcomes | `ReminderDeliveryQueue.tsx`, Worker/Express notification routes, review RPC | Operations visibility | Moderate | Fixed in source; end-to-end deployment verification pending |
| Reminder retries stopped after three attempts and missed scheduled dates were no longer queried | Worker reminder sweep, notification RPCs, outbox migration | Delivery recovery gap | High | Fixed in source with durable backoff, seven-day catch-up, stale-item expiry, and WhatsApp gateway idempotency; migration/provider rollout pending |
| Trainer could not see channel readiness or total sends in one place; manual sends were not counted | Dashboard, Worker notification route, message event RPC | Operations visibility | Moderate | Fixed in source; staging verification pending |
| Unused renewal-history writer bypassed the atomic renewal RPC | `backend/src/services/renewalService.ts` | Dead code | Cosmetic | Removed after confirming no source call sites |
| Unused dashboard summary component | `frontend/src/components/dashboard/StatRow.tsx` | Dead code | Cosmetic | Removed after confirming no source imports |
| Implementation plan contained an outdated E2E count | `docs/IMPLEMENTATION_PLAN.md` | Doc/code drift | Cosmetic | Updated to five Playwright tests |
| A WhatsApp “I paid” message cannot safely update the payment ledger | Worker, WhatsApp gateway, payment schema | Payment verification gap | High | Implemented as a deduplicated pending claim plus trainer approval; amount/method/date are entered only after external verification. Deploy and stage-test the live webhook |
| A member's outbound SMS/WhatsApp delivery history is not available as a per-member timeline | Notification event RPC, dashboard | Operations visibility | Moderate | Fixed in source by `member_notification_history` and the member profile timeline; migration and staging checks pending |
| Owner paid/due monthly report and destination are absent | Settings, Worker, notification schema | Owner workflow gap | Moderate | Fixed in source with a saved IST month-end schedule, immutable snapshot, durable email/WhatsApp outbox, configurable owner WhatsApp recipient, and both linked owner emails; live provider/staging checks pending |
| Outstanding balance reminders had no recurring cadence | Worker cron, notification types | Collections workflow gap | Moderate | Implemented as a consented weekly reminder from seven days after expiry; latest slot catches up after host sleep. Cadence is currently a product constant, not an owner setting |
| Free hosting does not guarantee the linked WhatsApp session stays connected | Gateway, hosting provider | Availability limit | High | Open by design: durable retries recover outbound work after downtime, but Baileys can still require QR relinking |
| Account manager had no source-enforced account cap or stable roles | Worker developer account routes, provisioning migration | Access control | High | Worker account creation uses database reservation/role advisory lock for 1 developer and 2 trainers; auth signup policy and actual account list still need staging verification |
| The two owner accounts do not yet share one gym workspace | `owner_user_id` API and database model | Tenant architecture gap | Critical | Fixed in source: explicit workspace resolver and data-preserving developer link migration; apply migration, link the exact accounts, and test isolation in staging before both logins are used |
| Trainer navigation mixed a dark gradient bar with light operations screens | `TopBar.tsx`, `FwMark.tsx`, `index.css` | Visual consistency | Moderate | Fixed in source: trainer navigation and member search now use the light operational surface; production browser review pending |

## History limitation

This workspace has no `.git` metadata. Commit history, remote configuration, and historical credential exposure cannot be reconstructed from this checkout.

## Responsibilities and state

| Responsibility | Current source of truth | Consistency / remaining work |
|---|---|---|
| Production API and member lifecycle | Cloudflare Worker; Express remains secondary/dev | Both runtimes retain duplicate validation/business code. Contract tests currently protect member consent defaults and payment idempotency only. |
| Payment and renewal writes | Atomic Worker/Express database RPCs | Local PostgreSQL migration and owner checks pass. Staging concurrency/API lifecycle tests remain. |
| Reminder scheduling | Cloudflare Worker cron | Express reminder cron was removed to avoid duplicate scheduled sends. |
| Reminder permissions | Separate member SMS and WhatsApp flags, default false | Couple partners have separate permissions. Consent events are retained by a database trigger. Real consent-capture process/provider templates still need staging review. |
| Reminder delivery | `notification_deliveries` plus claim/finish/list/review/expiry RPCs; gateway SQLite idempotency ledger for WhatsApp | Unique per owner/member/type/channel/date; retryable failures persist with backoff; catch-up lasts seven days; ambiguous results stop for review. Manual outcomes are counted separately without message content. |
| Trainer dashboard | Current dashboard metrics and follow-up queue | Visual hierarchy now emphasizes members, renewals, balances, and daily priorities. The performance panel is collapsible; trainer usability and receipt-ledger reconciliation still need real-world walkthroughs. |
| Owner monthly report | `gym_owner_monthly_reports`, `gym_owner_report_deliveries`, and Worker schedule | Snapshot and outbox are idempotent; due periods persist across host sleep and catch up. Verified provider credentials and production delivery remain untested. |
| Financial amount display | Frontend currency helper, Worker message formatting, Express message formatting | Inspected paths use INR major-unit values; atomic receipt/renewal RPCs remain the financial write authority. |

## Verified state transitions

- **Membership dates and closures:** Sundays and named gym closures block attendance only. The plan's calendar dates do not move.
- **Payment and renewal writes:** active Worker and Express mutation paths use atomic RPCs and owner context/idempotency keys. Local rollback-only ownership and existing migration checks pass; staging concurrency behavior is unverified.
- **Reminder claim:** database claim verifies workspace owner, member state/date, per-channel permission, and a unique idempotency key while serializing claims for the member.
- **Retryable gateway outage:** delivery returns to `pending` with exponential backoff capped at six hours and is retried while its seven-day recovery window is open.
- **Missed scheduled date:** Worker scans eligible membership dates and claims the original date key for up to seven days; the message text reflects the current date context.
- **WhatsApp request retry:** stable delivery UUID is stored in gateway SQLite before sending. Repeated requests return the cached provider result; changed content under the same key is rejected.
- **Ambiguous provider result:** SMS timeout, gateway-internal unknown, or expired SMS lease becomes `unknown` and is not automatically resent, avoiding duplicate communication. Expired WhatsApp leases can retry the same gateway key.
- **Expiry-day selection:** active and just-expired members with a due date today are eligible so the midnight expiry job cannot hide the reminder candidate.
- **Money representation:** app values are INR major units, with transactional receipt/renewal RPCs as the source of truth.

## Remaining priorities

### Before relying on reminders in production

- Apply migrations through `202612290001_notification_delivery_recovery.sql` to disposable Supabase staging; verify that the deployed Worker cron, secret bindings, and WhatsApp gateway image are in sync.
- Verify the actual SMS/WhatsApp consent wording, provider templates, quotas, send limits, and reconnect/reset behavior with real provider accounts.
- Expand cross-runtime contract/integration coverage or retire the unused runtime after confirming it is unnecessary.

### Before production release

- Rotate any database credential previously present in the source archive; inspect the real remote/history and invalidate the old credential. This checkout has no Git history.
- Confirm production Supabase auth/signup policy, roles, RLS, CORS, Worker Durable Object binding, and server secrets.
- Set up backup retention and complete a restore drill; define monitoring, escalation, and rollback ownership.
- Walk through daily trainer tasks with 3–5 trainers and reconcile dashboard money totals to real receipt ledgers.
- Apply migration `202612300001_shared_trainer_workspace.sql`, link the correct two owner accounts, and run tenant isolation tests in staging.
- Apply migration `202612300002_owner_reports_and_message_history.sql`, configure the chosen owner report channels, and verify a delayed delivery recovers after gateway wake.
- Implement the agreed inbound WhatsApp payment-claim queue with owner review. A WhatsApp/SMS claim must not directly mark a member paid.
- Add a configurable balance-due reminder cadence distinct from membership renewal reminders.

## Latest local verification

Current checkout passes 5 Playwright E2E tests, 7 frontend unit tests, 16 Worker tests, 3 cross-runtime API contract tests, and 12 WhatsApp gateway tests. Frontend/backend/MCP typecheck, frontend/backend production build, and WhatsApp gateway syntax checks pass. A disposable local PostgreSQL run also passes the workspace migration repeat-link check and `supabase/tests/owner_monthly_reports.sql`. These checks do not verify the configured production Supabase project, live WhatsApp/SMS/Resend providers, deployed migrations, or VPS durability.
