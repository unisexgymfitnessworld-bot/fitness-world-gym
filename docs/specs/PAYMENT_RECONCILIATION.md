# Payment Reconciliation and Owner Alerts

**Purpose:** make GymOS the reliable place to see who owes money, what was collected, and which communication still needs attention.

## Current behavior found in source

- Trainers create members and choose a plan and fee. Optional initial payment and later collections are saved as receipts; payment state and balance are maintained by atomic database RPCs.
- Renewal is a trainer action. Renewal history and any receipt are written together. Sunday and named closures affect attendance only.
- Fast2SMS/Twilio and WhatsApp send consented renewal reminders three days before the membership end date and on the end date. Members with an open balance get weekly follow-ups starting seven days after expiry. The weekly schedule catches up only its latest due slot after a host sleep.
- The WhatsApp gateway now forwards direct payment-claim text into a persistent SQLite retry queue and an authenticated Worker webhook. The Worker stores a deduplicated, owner-scoped claim and shows it to both linked trainers. There is still no payment gateway webhook or provider-backed verification.
- The source now shows a per-member outbound message timeline and supports a monthly paid/balance report with a configurable WhatsApp recipient and email delivery to the two linked owner accounts. Both report channels and the workspace still require deployed migrations and staging checks.
- Trainer accounts are connected by a new explicit shared-workspace mapping migration. The developer must link the actual two owners after migration; the source does not infer which accounts belong together.

## Recommended source-of-truth rules

1. A saved `payment_receipt` is the only GymOS evidence that money was collected. The current balance is derived from the membership fee, opening balance, and receipt ledger.
2. Cash or an external UPI/bank transfer is recorded only after a trainer verifies it outside GymOS.
3. A member-authored WhatsApp message is a **payment claim**, never proof of payment. It must not change a balance or payment status.
4. A payment provider can confirm an online payment only after server-side signature verification, provider event deduplication, currency/amount/reference checks, and an atomic receipt write.
5. Sending a reminder, payment link, or receipt never changes the payment ledger. A delivery status is not a payment status.
6. Every amount, receipt, member, and alert is scoped to the owning gym workspace. No global phone match may update a member when multiple records match.

## Target trainer workflow

### A. Add and maintain a member

1. Trainer enters name, normalized mobile number, plan, calendar start/end dates, agreed fee, consent by channel, and any amount actually collected.
2. Save creates the member and optional first receipt atomically. The screen immediately shows **Membership**, **Collected**, **Balance due**, and the next action.
3. Member profile holds one timeline: plan changes, attendance visits, receipts, and message delivery events. Editing contact or training notes never rewrites financial history.

### B. Attendance

1. Trainer searches by name or registration number and logs today's check-in; the server verifies membership eligibility and duplicate visit rules.
2. Sunday or a named gym closure returns a clear reason. The closure does not extend a plan.
3. Dashboard shows today's visit count and members with no recent visits. A visit is not inferred from a message or payment.

### C. Collect a payment

**Offline payment:** Trainer selects amount, date, and method after checking cash/UPI/card/bank externally. The atomic receipt operation updates the balance once.

**Online payment (recommended):** create a provider payment link for a specific member, amount, currency, and unique GymOS reference. Send it by the member's opted-in SMS/WhatsApp channel. A signed provider webhook confirms the payment; GymOS deduplicates the provider event and writes one receipt. Partial provider payments create partial receipts and leave the remaining amount due.

**WhatsApp self-report:** recognize simple English and Tamil payment phrases from a direct message. Save one claim per provider message ID. Preselect a member only when exactly one non-deleted gym record matches the sender's last ten digits; zero or multiple matches require trainer assignment. The dashboard does not parse or trust the amount written in the message. A trainer checks external records, enters verified amount/method/date, and approves. The atomic idempotent receipt path updates the balance once. A chat claim alone never marks the payment Paid.

### D. Reminders and owner view

- Member reminders are independent by channel and consent. Keep the three-day and due-date reminders. For open balances, send weekly reminders starting seven days after expiry; stop as soon as the balance is settled or membership due date changes.
- Every delivery has a stable ID, channel, member, template type, scheduled time, provider result, retry state, and review state. A timeout with unknown provider outcome is shown as unknown; it is not blindly resent.
- Owner dashboard shows current open balance and member list, collected today/month, overdue members, receipts, channel readiness, messages sent by channel, and per-member failures/uncertain outcomes.
- Optional owner digest summarizes paid, due, overdue, and failed-delivery counts. Configure the destination per gym owner; do not use the gym WhatsApp sender number as an implicit destination.

## State flow

```text
Member fee due
  ├─ cash / direct UPI → trainer verifies → receipt saved → balance recalculated
  ├─ payment link → signed provider success webhook → receipt saved → balance recalculated
  └─ WhatsApp “paid” claim → pending trainer review → verify externally → enter verified amount → receipt saved
                                       └→ rejected / duplicate / cannot match → review state
```

Only a verified provider event or explicit trainer confirmation reaches `receipt saved`.

## Provider and model recommendation

- Use deterministic message templates and a small parser for structured payment claims. **No LLM is needed.** An LLM cannot prove a bank transfer and can misread names, numbers, or amounts.
- For Indian UPI/card collection, a payment-link provider such as Razorpay is a suitable candidate. Use provider webhooks as the authority, validate raw-body signatures, deduplicate event IDs, and confirm captured amount/currency/reference before recording a receipt.
- Baileys is a linked-device WhatsApp Web integration and can lose its session. Keep it only for a free pilot with persistent storage and visible reconnect status. If messaging must not depend on QR session continuity, move to the official WhatsApp Business Platform and budget for provider charges and approved template rules.
- Keep SMS separate from WhatsApp. The current Fast2SMS/Twilio configuration can deliver outbound SMS; neither SMS acceptance nor WhatsApp acceptance means the recipient received or read it.

## Hosting and recovery limits

- The Worker reminder sweep runs every ten minutes. A gateway outage leaves retryable delivery work in Supabase; the next sweep retries it with backoff. WhatsApp retries reuse the same delivery UUID, and the gateway caches the first send result in SQLite.
- The current recovery window is seven days. Work older than that expires for review. SMS timeouts are marked unknown because the provider send cannot be replayed with a matching idempotency key; the trainer must check before sending again.
- Keep `/data` on persistent storage so the WhatsApp auth state and retry ledger survive image redeploys. Do not try to defeat a free host's idle policy with fake pings. A live process and stored credentials still cannot guarantee that WhatsApp will keep the linked-device session authorized.
- For this single WhatsApp gateway on a free pilot, Altare Docker App Hosting is the better fit than InstaBox Free: Altare documents long-running app processes and retained data folders. Its current Always Free plan has no uptime SLA. InstaBox Free documents forced idle pause, maximum run windows and cooldowns; its terms prohibit artificial activity intended to bypass pausing. Move to official WhatsApp Business Platform or paid hosting if uninterrupted service becomes a requirement.
- There is no inbound SMS path or member email notification in the current application. Supabase auth email is only for trainer account flows.

## Source implementation and known scope

The shared trainer workspace and report destination are implemented in earlier migrations. Migration `202612300003_payment_claims_and_balance_reminders.sql` adds the private payment-claim intake/review RPCs, payment claim table, atomic trainer account reservation, and the weekly overdue balance delivery type. The Worker and Express expose trainer claim APIs; the dashboard has an approval/rejection queue. Configure `GYM_WORKSPACE_OWNER_USER_ID`, the matching gateway/Worker secret, and the gateway's Worker webhook URL before deployment.

Online card/UPI payment links and signed payment-provider webhooks are still outside this implementation. An owner manually verifies external payments. There is no inbound SMS or member email reminder path. WhatsApp linked-device authorization can still be revoked by WhatsApp; persistent gateway storage and the Supabase outbox recover ordinary sleep/restarts but cannot promise no disconnect or exact-time delivery.

## Acceptance checks

- A member claiming payment by WhatsApp does not change the receipt ledger or balance until trainer confirmation.
- A valid, captured provider event creates exactly one receipt; duplicate webhook deliveries return success without a second receipt.
- Wrong signature, wrong currency, mismatched amount/member reference, or unsupported provider status never creates a receipt.
- Partial payment updates the remaining balance; overpayment is blocked or explicitly represented as credit by a documented rule.
- An offline trainer receipt and online provider receipt both appear in the same member history and dashboard totals.
- Paying a balance suppresses future dues reminders; retries do not duplicate messages; uncertain sends remain reviewable.
- Owner alerts contain a concise, privacy-safe summary and never expose another workspace's data.
