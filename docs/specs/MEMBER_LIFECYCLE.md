# Technical Specification: Trainer Member Lifecycle

**Scope:** trainer-created member, first/partial payment, later payment, expiry, and trainer-approved renewal.  
**Source of truth:** authenticated Worker API + Supabase PostgreSQL transactions/RPC.  
**Out of scope:** member login, auto-renewal/charging, and holiday-based plan extension.

## Actors and permissions

- Fitness World has one separate developer account and two owner accounts. The developer provisions accounts and operates service settings; owner access is for gym workflows.
- The Worker now refuses to provision more than one developer and two owner accounts. An existing account's role cannot be changed in place.
- The source now maps both owner logins to one canonical `owner_user_id` through `trainer_workspace_members`. Apply the shared-workspace migration and have the developer explicitly link the correct accounts before staging both logins.
- Developer can administer accounts only through explicit trusted `app_metadata.role` and authorized developer endpoints.
- Public, unauthenticated, and member callers cannot access trainer records or pairing secrets.
- Workspace identity is derived server-side; body/query `ownerUserId` is never trusted for a normal trainer action.

## Domain records

### Member snapshot

`id`, `owner_user_id`, generated `reg_no`, `name`, `phone`, `age`, `gender`, `join_date`, `goal`, optional fitness notes, `training_type`, `plan_type`, `membership_start`, `membership_due`, `fees_amount`, `payment_status`, `status`, `partial_paid_amount`, `opening_balance_amount`, `balance_amount`, created/updated timestamps.

### Payment receipt ledger

`id`, `member_id`, `owner_user_id`, unique `receipt_no`, `paid_on`, optional membership-cycle start, `amount`, `opening_balance_amount` applied, `method`, optional `note`, optional `idempotency_key`, timestamps.

### Renewal history

`id`, `member_id`, `owner_user_id`, old/new plan and dates, fee amount, payment status, renewed date, unique nullable idempotency key per owner, request payload fingerprint.

### Attendance and closure

Attendance records the member, visit date, optional weight, owner relationship via member. `gym_closures` stores owner/date/name with a unique `(owner_user_id, closure_date)` constraint. Sundays are rejected by database rule.

## API contract

All requests use `Authorization: Bearer <Supabase access token>` and JSON envelope `{ success, data }` or `{ success:false, error:{code,message} }`. API base in production is the Worker `/api` URL.

| Method/path | Purpose | Key checks |
| --- | --- | --- |
| `GET /members?search=&status=&payment=&open_balance=true&page=&limit=` | Trainer-scoped member list | Status/payment enums, page ≥1, limit 1–500; open-balance query filters `balance_amount > 0`, including carried debt. |
| `POST /members` | Create member; initial receipt included in atomic create when amount received > 0 | Name, 10-digit phone per current India-focused form, valid age/enum/date, plan, fee ≥0, payment-state invariants, due ≥ start. |
| `PUT /members/:id` | Update member profile | Same validation; ownership check; keep ledger-controlled balances/payment status from being overwritten by profile edit. |
| `GET /members/:id` | Get one member | UUID and owner scope. |
| `GET /members/:id/payments` | Receipt history | Owner scope; avoid returning another tenant's receipt. |
| `POST /members/:id/payments` | Collect a later payment | Amount >0 and ≤ due; date not future; method enum; idempotency key; transactional receipt/balance allocation. |
| `PATCH /members/:id/renew` | Trainer confirms next plan | Plan/date/fee/payment validation; idempotency key; preserve prior balance; write renewal history and receipt together. |
| `GET /members/:id/renewals` | Renewal history | Owner scope. |
| `POST /attendance` | Log visit | Member ownership, eligible member/date rule, not Sunday/closure, idempotent/duplicate visit policy. |
| `GET/POST/DELETE /gym-closures` | Manage named closure dates | Trainer scope, valid local calendar date/name, one closure per trainer/date. |

## State and amount rules

- `Paid`: collected for current plan equals fee; current-cycle balance is zero.
- `Pending`: collected for current plan is zero; current-cycle due equals fee.
- `Partially Paid`: `0 < collected < fee`; current-cycle due is fee minus collected.
- A zero-fee plan needs a product decision; do not infer a payment receipt of zero.
- Overall due = outstanding opening balance + current-cycle due. Display both components in detail views.
- Renewal carries previous overall due as the next plan's opening balance and adds new-plan due. It does not hide/forgive old debt.
- Any `Paid`/`Expired` state does not trigger a renewal. Trainer must choose **Renew** and submit.
- For fixed plans, end date is computed by the documented calendar-month rule from start. For custom plan, date is explicit and `end >= start`. Closed days do not alter either date.

## Write sequence and idempotency

1. Authenticate token; resolve trainer ID; validate request shape/enums/date/amounts.
2. Generate a UUID request key once in the UI and retain it across timeout retries for the same unchanged payment. The API requires this key; it does not invent a new key for each retry.
3. In SQL transaction: acquire a request lock; verify owner and non-deleted state; compare the request key against the member, payment date, amount, and method; update membership/payment balance and insert receipt/history; return the canonical row.
4. If the same key and financial details repeat, return the original committed result without inserting another receipt. Reusing the key for a different member, date, amount, or method returns a conflict. The first request's note and receipt number remain canonical on a replay.
5. UI replaces local data from returned server row and shows receipt/status. On ambiguous network failure, query the record/history before advising a new action.

## UI/UX states

- **Enrollment:** group essentials, plan, and payment; show live fee, received, and balance; lock calculated dates for fixed plans; preserve values on validation/server failure.
- **Member profile:** always surface status, plan dates, total due split, next action, and last attendance. Detail payment desk shows receipts and prior opening balance.
- **Renewal modal:** show current plan/dates/balance; show proposed plan/date/fee/payment and carried balance before confirmation; button is pending while saving and blocks duplicate clicks.
- **Empty:** explain what the trainer can do next with one primary action (Add member, record first payment, or schedule a closure).
- **Unavailable:** distinguish offline/not configured from an empty list; provide retry and preserve local form values.
- **Success:** toast/inline confirmation includes useful result such as amount/receipt reference, not only “Saved”.

## Validation and edge cases

- Reject impossible date strings, due date before start, unsupported plan/payment/method, negative/non-finite values, partial ≥ fee, malformed member/closure IDs, and future payment date.
- Duplicate member phones: current form validates format but product/database uniqueness is not established; define whether duplicates are allowed (shared family phones are possible). Warn rather than block until policy is chosen.
- Requests can time out after database commit. Retry with same idempotency key; do not generate another key for an unchanged request.
- Two trainers cannot use a guessed member UUID. Query and write scopes include owner ID; RPC checks owner under row lock.
- Two simultaneous payment/renewal operations serialize on member row. Recompute balance from ledger within transaction.
- A closure may be entered after an attendance record exists. Do not silently delete historical attendance; decide whether closure creation warns or blocks when a visit already exists.
- Current account caps do not prove atomic account provisioning. Do not launch the second owner account until workspace migration/backfill, explicit account linking, and cross-account isolation tests pass in staging.
- Sunday classification uses gym-local date. Current app/cron assumes Asia/Kolkata; timezone must be explicitly stored before multi-timezone deployment.
- If SMS provider fails after membership transaction succeeds, retain the member/receipt transaction and show message failure separately. Never roll back a payment because a reminder failed.
- Deleted members should be soft deleted and excluded from active metrics; retain/allow export according to retention policy.

## Observability and audit

Attach request ID, authenticated actor ID, member ID, operation, idempotency-key hash, duration, and result code to server logs. Redact tokens, full phone, health notes, QR payload, receipt notes where sensitive. Audit payment corrections, member deletion, workspace transfer, and admin account operations. Alert on rate-limit spikes, provider failures, failed scheduled jobs, and migration mismatch.

## Acceptance tests

1. Create a 2-month member with fee 2,400 and received 900 → exactly one receipt of 900, remaining 1,500, correct end date.
2. Retry enrollment/payment/renewal after response loss with same key → no duplicate ledger row.
3. A later payment of 1,500 settles the current plan and updates status/total due correctly.
4. A renewal retains old due as opening balance and exposes both amounts.
5. Renewing an expired member occurs only after trainer confirmation.
6. Sunday and closure-date attendance fail at the server and database boundary; member plan end remains unchanged.
7. Neither owner can access another gym's records; both Fitness World owners see the same records; the developer role cannot use the owner dashboard.
8. Provider failure does not roll back saved member/payment data and is visibly reported.
