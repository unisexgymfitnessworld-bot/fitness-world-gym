# Membership Reminder Delivery Specification

## Purpose

Help a trainer contact a member before a plan ends and on its final calendar day, while preventing messages to members who have not agreed to that channel, duplicate sends, and silent provider failures.

## Actors and workflow

1. A trainer adds or edits a member and records SMS and WhatsApp permission independently. Couple members have separate permission fields.
2. A scheduled Worker finds eligible memberships three days before expiry and on the expiry date. For positive balances, it sends the expiry-day notice plus weekly follow-ups starting seven days later. It catches up the latest weekly slot after a host sleep instead of sending a burst of missed weekly messages. Sunday and named gym closures affect attendance only; they do not move membership dates.
3. For each eligible member, reminder type, channel, and original calendar date, the Worker requests an atomic delivery claim. The database verifies workspace ownership, current plan date/status, reminder date, and channel permission.
4. The Worker calls the configured provider and records success, a definite failure, a retryable result, or an ambiguous result against the lease.
5. Retryable outages return the outbox item to `pending` with exponential backoff capped at six hours. A WhatsApp reminder carries its stable delivery UUID into the gateway's persistent idempotency store, so a network retry asks for the previous result instead of sending a duplicate. Ambiguous outcomes stop automatic resend and stay visible for trainer review.
6. The dashboard shows channel readiness, sent-message totals, queued reminders, and failed/ambiguous deliveries. Manual sends and payment-receipt sends are counted without storing message bodies or phone numbers. After checking a reminder issue, the trainer can mark it reviewed; this hides it from the active issue queue but preserves the delivery record.

## Business rules

- Existing and newly added members default to opted out for both automated channels.
- On profile edits, an omitted permission field keeps its current value so an older client cannot silently revoke consent. An explicit false records revocation.
- SMS permission never implies WhatsApp permission, or vice versa. One partner's permission never applies to the other partner.
- Automated reminders allow active or expired status when the current membership dates still match the original scheduled reminder. The seven-day catch-up window keeps messages useful after a short outage.
- Membership date remains the selected plan date. Gym closure policy does not extend the plan.
- Custom plans shorter than a month remain excluded from automated renewal reminders; fixed one-month plans remain eligible even in February.
- A reminder is unique by owner, member, reminder type, channel, and scheduled calendar date.
- `balance_overdue` is eligible only when the member's current balance is positive and the scheduled date is a seven-day step starting seven days after the current membership due date. Renewing or settling the balance prevents future claims.
- A self-hosted WhatsApp network retry is safe only when it carries the same delivery UUID and the gateway's SQLite deduplication ledger is available. A gateway result marked unknown is not retried automatically. SMS provider timeouts remain ambiguous because the provider has no matching idempotency key.
- A deleted member, changed membership date/status, changed consent, or wrong owner cannot claim a delivery.
- Marking an issue reviewed never retries or changes the provider outcome; only the owner-scoped review RPC can hide it from the active issue list.
- Manual trainer-initiated messages use the explicit message flow; they do not mark the scheduled three-day reminder as sent.

## Data model

`members` stores current permission and the most recent consent time for each channel. `notification_consent_events` retains grant/revoke events. Both events are recorded after a member row exists; the table has no client-facing or service-role table grants.

`notification_deliveries` stores one row per scheduled reminder key with status `pending`, `sending`, `sent`, `failed`, or `unknown`, an unbounded attempt counter, next retry time, a short provider request ID, a sanitized error code, a ten-minute lease, and optional review time/owner. Direct table access is revoked; trusted callers use service-role-only list, claim, finish, review, and expiry RPCs. `notification_message_events` stores manual and payment-receipt send outcome/count data only and never stores message bodies or phone numbers.

| State | Meaning | Next step |
|---|---|---|
| `pending` | First send has not started | Claim and send |
| `sending` | A worker holds the lease | Finish once with the provider outcome |
| `sent` | Provider accepted the message | Terminal for this key |
| `failed` | Permanent provider rejection or reminder recovery window closed | Trainer reviews/follows up; no automatic resend |
| `pending` | Not yet sent, or retryable result waiting for backoff | Worker claims it when its retry time arrives |
| `unknown` | Provider outcome is ambiguous or a lease expired | Stop automatic retries; surface for review |

## RPC contract

### `claim_notification_delivery`

Inputs: owner ID, member ID, reminder type, channel, and scheduled date. Returns zero rows when the member/date/consent/owner is ineligible or another worker already owns/sent the delivery. Returns delivery ID, lease token, and attempt count when a worker may send.

### `finish_notification_delivery`

Inputs: delivery ID, lease token, succeeded flag, optional provider request ID, sanitized error code, and ambiguous flag. Only the matching active lease can be finished. Success is terminal; known failures receive bounded backoff; ambiguity is terminal and is not blindly resent.

## Validation and access rules

- Member create APIs accept booleans only for consent; omitted fields default false and `null`/strings are rejected. Update APIs preserve omitted legacy fields and still reject `null`/strings.
- The Worker derives the owner from the verified trainer identity. The database rechecks owner equality before claiming.
- Public, anonymous, authenticated, and service-role direct table privileges are revoked for delivery and consent ledgers. The service role can execute the narrow RPCs only.
- Do not put phone numbers, message bodies, provider tokens, or provider response text into delivery error codes or structured logs.

## Verification

- Shared API contract test: frontend, Express, and Worker consent defaults and payload validation agree.
- Worker test: one channel can fail and retry without resending the other successful channel; opted-out members do not receive reminders; renewal dates catch up within seven days; weekly balance reminders select only the most recent scheduled week after downtime.
- Gateway test: retrying the same delivery UUID returns the prior result and a changed payload with that UUID is rejected.
- Dashboard message card shows channel status and sent totals; delivery issues explain whether a message is retrying, failed, or uncertain.
- Rollback-only PostgreSQL test: owner isolation, deduplication, consent gating, retry backoff, stale-item expiry, manual outcome logging, ambiguous no-resend, and catch-up dates.
- Payment-claims SQL test: the `balance_overdue` delivery key is owner-scoped and deduplicates the same weekly schedule date.
- Full ordered migration chain must pass on a disposable PostgreSQL/Supabase-compatible database before staging.
- Staging must separately verify live provider templates, actual consent process, real retries, cron wiring, and member delivery.
