# Implementation Plan

## Sequence and dependencies

### 1. Confirm environment and trusted access

- Provision Supabase auth/project, disable public sign-up unless requested, configure trusted trainer/developer roles, Worker secrets, frontend API URL, CORS, and production URLs.
- Set `VITE_DEMO_MODE=false` in production. The app now refuses preview sign-in when authentication/API configuration is incomplete.
- Rotate any database credential previously present in source history; scan Git history and deployment secrets.

### 2. Database readiness

- Apply every migration in filename order to a disposable database first.
- Check atomic RPC definitions, grants/revokes, ownership filters, trigger behavior, unique indexes, and data migration effects.
- The runner now tracks checksums, applies ordered pending migrations in per-file transactions, and refuses an existing untracked schema unless it is explicitly adopted after review.
- Run `npm run migrate --workspace @fitness-world/backend -- --dry-run` with the intended `DATABASE_URL` before applying migrations; use `--adopt-through <last-verified-file>` only after confirming the live schema and backup.
- Complete clean-install and upgrade checks in disposable Supabase staging before production rollout.

### 3. Canonical API and contracts

- Cloudflare Worker is the documented production API and owns scheduled reminders; Express remains a secondary/dev API and has no competing reminder scheduler.
- Member consent defaults and payment idempotency are checked across frontend, Express, and Worker with shared contract fixtures. Broader API schema sharing is still needed to reduce drift.
- Verify auth/role checks, tenant scoping, payload validation, payment/renewal idempotency, error codes, rate limiting, and pagination.
- Verify `open_balance=true` and `due_soon=true` server filters return all matching records under pagination.
- Verify the production Worker Durable Object binding is present and the login/SMS limit decision fails closed if the binding is unavailable.
- Add request correlation IDs and redact sensitive fields.

### 4. Core trainer UI

- Implement/read through onboarding and dashboard empty/failed states.
- Verify member create/edit → current plan and payment details → profile.
- Verify payment desk → receipt → current/opening balance.
- Verify expiry alert → trainer-selected renewal → history and receipt.
- Verify attendance + closure calendar, including Sunday and named closure rejection.
- Verify no change to membership dates due to closures.

### 5. Communications, exports, and admin

- Automated reminder consent is independent for SMS and WhatsApp. New members default opted out; profile edits preserve omitted legacy values. Per-channel results are recorded in a durable outbox; retryable outcomes use backoff and missed reminder dates catch up for seven days. WhatsApp retries use the gateway's persistent idempotency ledger; ambiguous outcomes stop for review. The trainer dashboard surfaces channel readiness, message totals, and delivery issues. See [REMINDER_DELIVERY.md](specs/REMINDER_DELIVERY.md).
- Test provider templates, quotas, retry timing, and manual review with real SMS/WhatsApp accounts in staging.
- Confirm QR is only fetched through authenticated API; remove gateway token from any response to the browser.
- Review reports/exports, account operations, transfer, diagnostics, and audit trails for tenant scope and redaction.

### 6. MCP and integrations

- Use MCP only as a local stdio bridge with a trainer access token. Verify no service-role path, only read-only tools, bounded pagination, masked PII, and safe errors.
- Test MCP initialization/list/call/resource/prompt with a local MCP inspector or compliant host, then with separate trainer accounts.

### 7. Test and release

- Run `npm run typecheck`, `npm run build`, `npm run test:unit`, `npm run test:e2e`, API integration/contract tests, tenant-isolation suite, dependency audit, and accessibility checks.
- Apply DB migration in staging → deploy Worker → deploy frontend; execute smoke tests for login, create member, partial receipt, payment, renewal, closure, and reminder.
- Verify backups/restore and rollback steps, then release with monitoring and a named operator.

## Components and data flow

| User action | UI | API/service | Database | Result |
| --- | --- | --- | --- | --- |
| Add member | `MemberSheet` | `POST /members` / atomic create | `members` + optional `payment_receipts` | Member, reg number, correct balance, receipt |
| Update profile | `MemberSheet` | `PUT /members/:id` | owner-scoped `members` | Updated profile without rewriting payment history |
| Collect payment | `MemberProfile` Payment Desk | `POST /members/:id/payments` | locked member + receipt transaction/RPC | receipt + opening/current balance adjustment |
| Renew | `RenewModal` | `PATCH /members/:id/renew` | member + renewal history + optional receipt | new plan, carried balance, idempotent result |
| Log visit | profile attendance panel | `POST /attendance` | attendance + closure trigger/RPC | visit or clear closed-day error |
| Add closure | settings schedule | `POST /gym-closures` | owner/date-unique `gym_closures` | named blocked date; plan date unchanged |
| Send scheduled reminder | Worker cron | `claim_notification_delivery` → provider → `finish_notification_delivery` | owner-scoped `notification_deliveries` | separate per-channel state, safe retry, no payment mutation |
| Send manual message | `SmsModal`/follow-up queue | Worker message route | provider result | explicit trainer action; does not change scheduled-reminder status |

## Files/components to maintain

- Shared contracts: current `frontend/src/lib/validations.ts`, Worker validators, and `backend/src/services/schemas.ts`; next step is a shared package to prevent drift.
- Screens: `Dashboard.tsx`, `MemberTable.tsx`, `MemberSheet.tsx`, `MemberProfile.tsx`, `RenewModal.tsx`, `SettingsModal.tsx`.
- Services: `memberService`, `paymentService`, `renewalService`, `attendanceService`, `gymClosureService`, and their Worker counterparts.
- Migrations: `supabase/migrations/` in order; APIs must not be deployed ahead of required schema.
- Tests: 5 Playwright E2E tests, frontend unit tests, Worker tests, cross-runtime contract tests, and rollback-only PostgreSQL ownership/reminder suites. Staging and real-provider integration suites remain to add.

## Definition of done

- Acceptance criteria in [docs/specs/MEMBER_LIFECYCLE.md](specs/MEMBER_LIFECYCLE.md) pass.
- Authenticated owner is enforced for every read/write and tested across two trainers.
- Retries/concurrency cannot duplicate receipts or renewals.
- UI shows correct dates, balance breakdown, follow-up, closure, and provider states.
- Typecheck/build/E2E/integration/security review pass in a clean environment.
- Migration and deployment evidence is recorded; no production success is inferred from local tests.

## Error report

No concrete error message or reproduction was supplied in the request. Earlier implementation work fixed a report-filter month parsing issue and an inferred UUID/string mismatch in Express renewal handling. Current verification covers five Playwright E2E tests, frontend unit tests, Worker tests, frontend/Express/Worker contract tests, the full ordered migration chain on a fresh local PostgreSQL 16 database, rollback-only reminder delivery checks, and rollback-only owner-context checks. No staging or production database, provider account, or deployment is connected.
