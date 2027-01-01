# WhatsApp Payment Claims

## Goal

Capture a member's WhatsApp “paid” message as a review item without changing the payment ledger. A trainer confirms the matching bank, UPI, or cash record and enters the verified amount before GymOS writes a receipt.

## Flow

1. Baileys receives a direct, non-group WhatsApp text/caption. It ignores messages from the gym account, group/status/broadcast messages, unsupported payloads, and messages that do not resemble a payment claim.
2. The gateway writes the provider message ID, sender phone, excerpt, and WhatsApp event time to its SQLite retry queue before attempting the Worker webhook. A persistent `/data` volume preserves queued items across ordinary host/process restarts. Failures retry with exponential delay; provider message IDs deduplicate repeats.
3. `POST /api/internal/whatsapp/payment-claim` requires the same strong bearer secret configured on the gateway and Worker. Its streamed JSON limit is 4 KB. The Worker uses the configured canonical gym owner UUID and writes through a service-role-only RPC.
4. PostgreSQL stores a unique owner/message ID claim and matches the final 10 digits of the sender to non-deleted gym member numbers. Exactly one candidate is preselected. Zero or multiple candidates remain unassigned for trainer selection.
5. Both linked trainer accounts see pending claims in Dashboard. The queue refreshes every minute and on demand. A trainer selects the member, enters the externally verified amount, method, and paid date, and approves or rejects.
6. Approval locks the claim, calls `collect_member_payment_atomic` using the claim UUID as the receipt idempotency key, and marks the claim approved in the same database transaction. A duplicate approval returns the prior receipt. A rejection never writes a receipt.

## API and data contract

- `GET /api/payment-claims` — list up to 100 pending claims in the verified trainer's shared workspace.
- `POST /api/payment-claims/:id/approve` — `{ memberId, amount, method, paidOn, note? }`. Amount must be ₹1 to ₹10,00,000 with at most two decimal places; method is Cash, UPI, Card, Bank Transfer, or Other; paid date is real and not in the future; the payment RPC rejects amounts above the remaining balance.
- `POST /api/payment-claims/:id/reject` — `{ note? }`, with a 180-character note cap.
- Internal webhook JSON — `{ providerMessageId, senderPhone, message, receivedAt }`. The gateway caps message text at 800 characters and phone to 10–15 digits.
- `whatsapp_payment_claims` stores owner, unique provider message ID, sender digits, nullable member, match state, message excerpt, received time, pending/approved/rejected status, reviewer, review time, optional receipt ID, and short review note. Direct table access is revoked; Worker access is through narrow service-role-only RPCs.

## Failure behavior

- If the Worker is unavailable, gateway claim payloads remain in SQLite and retry after backoff. A `202` webhook response means accepted/deduplicated by the Worker and safe for the gateway to remove from its pending queue.
- If WhatsApp sender numbers have no unique local match, the trainer must assign the right member manually. A claim must never be assigned by amount/name text.
- If an approval request times out after commit, retrying the same claim returns the existing receipt rather than collecting twice.
- If the receipt amount is over the member's open balance, the transaction rolls back and the claim remains pending.
- The HTTP/payment claim is not a bank API and cannot verify money. No LLM or text parser is treated as payment evidence.
- If WhatsApp logs the linked device out, the gateway may require QR pairing. Persistent storage protects an ordinary restart, not account revocation.

## Balance reminder policy

Members with a positive balance receive the existing expiry-day notice and a weekly reminder starting seven days after membership expiry. Each channel requires explicit member consent. The database validates positive balance, owner, status, and weekly date. The Worker computes the most recent weekly slot after a sleep so recovery sends one current reminder, not a burst of stale reminders. No weekly reminder is queued after the balance is settled or the plan end date moves into the future.

## Verification

- Worker tests cover English/Tamil phrase detection, due-date catch-up, bearer rejection, scoped list, verified approval payload, and rejection payload.
- Gateway test covers persistent inbound enqueue, dedupe, reopen, and completion.
- `supabase/tests/payment_claims.sql` covers unique intake replay, one-phone match, ambiguous phone match, no automatic balance mutation, owner isolation, idempotent approval/receipt, weekly outbox claim/dedupe, and concurrent account-cap reservation.
- Live gateway delivery, real trainer login/RLS, actual receipts, SMS/WhatsApp providers, and host pause/reconnect must still be checked in staging after deployment.
