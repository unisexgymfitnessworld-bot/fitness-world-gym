# Fitness World GymOS: member and trainer guide

This guide follows the live trainer desk workflow and the rules enforced by the API and database.

## Who signs in

GymOS is currently a trainer-operated app. Trainers sign in at [Fitness World GymOS](https://fitness-world-gymos.vercel.app/) on desktop or mobile. Members do **not** have a separate app login or self-service portal in this release. A trainer keeps each member's profile, payment ledger, visit history, plan, and contact permissions up to date.

## Member journey

1. **Join the gym.** The trainer creates the member profile and agrees the plan dates and fee with them. The member gives their contact details and separately agrees or declines SMS and WhatsApp reminders.
2. **Receive a plan and receipt.** The trainer records the actual amount received. A full payment shows no current-plan balance; a partial payment leaves the remainder due. Choosing a plan or receiving a reminder never charges the member.
3. **Check in.** The trainer records the visit in the member profile. A member can check in only while their membership is eligible. Sunday, a named gym-closure date, duplicate same-day visits, and future visit dates are blocked. Closure days do not extend a plan.
4. **Receive reminders when eligible.** With that channel's consent and a configured provider, the member can receive a reminder three days before the plan ends and on its due date. If a balance remains, follow-ups repeat weekly starting seven days after expiry. The member's WhatsApp/SMS permission is stored separately; one channel or one partner's consent does not enable another.
5. **Pay the trainer.** The member pays through the arrangement made with the gym. GymOS does not verify cash, bank, UPI, or card transactions. The trainer records verified money received. A WhatsApp message saying “paid” does not itself change a receipt or membership; any payment claim must be reviewed and verified by a trainer.
6. **Renew only by agreement.** The trainer and member agree the next plan. Renewal is a separate trainer action and is never automatic. Any outstanding old balance carries forward and remains visible.

## Trainer's first setup

1. Open the production URL and sign in with the trainer account.
2. On **Overview**, check active, due, renewal, and collection figures. Use **Members** to open the register and search a person by name, phone, or registration number.
3. Open **Settings → Profile** to set the trainer's own details. Use **Settings → Gym access** to review the shared trainer workspace and gym days/closures.
4. Open **WhatsApp** in the side menu or Settings to pair the gym's WhatsApp device. Keep the pairing QR private. If the linked session disconnects, reconnect it from that page; queued reminder attempts can retry after the gateway is back.
5. Open **SMS & status → SMSGate connection** to save the gym's SMSGate credentials and device details. The app stores provider credentials encrypted. Provider acceptance is not proof that a member received or read a message.
6. In each member's profile, record SMS and WhatsApp consent independently. Automatic messaging should only be enabled for a channel that has both working provider configuration and member consent.
7. If the gym wants a monthly report, open **Settings → Owner report**, choose the report channels and destination, then save. The report runs on the last day of the month at 9:00 AM India time; a trainer's WhatsApp destination must be verified before WhatsApp delivery is available.

## Daily trainer workflow

1. **Review Overview.** Read the member-status chart, plans, fees collected, and balances. Open the relevant member or follow-up list from the figures.
2. **Add one member.** Select **Add member**, fill identity/contact information, plan type, start/end dates, agreed fee, training type, and reminder permissions. Record an initial payment only if money was actually received. For a couple plan, check both profiles and each person's consent.
3. **Import an existing sheet when onboarding a batch.** From Overview, choose **Import member sheet** and use **Get Excel template** if needed. Upload CSV or Excel, review row errors and skipped duplicate name+phone pairs, then import the reviewed rows. Required columns: Name, Phone, Age, Gender, Weight, Height, Goal, Plan Type, Membership Start, Plan Renewal Date, and Fees. A dated amount paid can create a receipt; a paid amount without a valid payment date remains pending for review. Imports accept up to 500 rows at a time. Import does not rebuild visit, gym-closure, or full renewal history; restore those from a GymOS backup under Settings.
4. **Record attendance.** Open the member profile and record today's visit. Correct a wrong entry by reviewing the saved history; do not make a duplicate same-day check-in.
5. **Collect a later payment.** Open the member's Payment Desk, verify the external payment, enter the amount actually received, date, and method, then save. The app creates a receipt and recalculates outstanding balance. Use the saved receipt/payment history to confirm the result after a network error before retrying.
6. **Work the Follow-ups queue.** Treat balance collection and renewal as separate actions. One expired member may appear in both. Send a reminder only through a ready, consented channel. A reminder send never marks a payment received.
7. **Renew when the member agrees.** Open **Renew**, select the new plan and dates, confirm fee and amount received, and save. For a currently active plan, the next plan normally starts the day after its end; for an expired plan it normally starts today. Check the displayed carried balance and new receipt after save.
8. **Suspend or restore access when needed.** Use the member's **More** actions. Suspended members remain in the records but cannot check in; restoring them recalculates status from their plan dates/payment state. Suspension does not erase a balance.
9. **Remove a member only when appropriate.** Delete is a soft-delete state in the gym data, excluded from normal active counts and check-ins. It is not a workspace-wide data wipe. Use the dedicated shared-gym reset/export controls only when intentionally resetting the entire gym, and read the confirmation and backup steps first.
10. **Review records and reports.** Use **Reports & export** for member/report exports and review an individual member's payment, renewal, and attendance history. Keep receipts as the source of truth for money collected.

## Member status and payment meanings

| Status | Meaning | Trainer action |
| --- | --- | --- |
| Scheduled | Plan start is in the future | Confirm details; it becomes active when its dates allow access |
| Active | Plan is in date and not suspended | Record visits, payments, and reminders according to consent |
| Expired | Plan end passed, or due today with a pending/partial balance | Follow up on balance and discuss renewal; do not assume the member renewed |
| Suspended | Trainer temporarily blocked gym access | Resolve the reason, then restore when appropriate |
| Deleted | Soft-deleted profile, hidden from normal operations | Use the app's recovery/reset policy; don't recreate blindly if history must be retained |

Payment status is based on recorded receipts for the current plan: **Paid** means that plan's fee is collected; **Partially Paid** means some is collected and a balance remains; **Pending** means none is recorded. Overall debt can include an older carried balance, so inspect the member's balance detail before closing a follow-up.

## What happens when services fail

- The Cloudflare Worker checks the VPS gateway every 10 minutes. Two consecutive unavailable/disconnected checks create an email incident for the developer and linked trainers. A live VPS reporting under 1,024 MiB free triggers a developer email, at most once per day.
- Separate external UptimeRobot monitors check `https://fitness-world-gymos.vercel.app/` and the Worker `/health` endpoint every 5 minutes. They do not prove WhatsApp, SMSGate, Supabase, or VPS are healthy.
- While WhatsApp is offline, the same disconnected WhatsApp sender cannot send its own outage alert. The independent email path is used for the alert, and queued member reminders wait for reconnect/retry. Never assume a queued reminder reached the member.
- If the Worker itself is down, its scheduled VPS check cannot run. The separate UptimeRobot Worker monitor can detect an unavailable `/health` endpoint independently. Its attached alert contact is the account email, while the intended developer address remains unconfirmed.
- The app does not offer an end-user member login, online payment capture, or automatic renewal/charge. The trainer verifies money outside GymOS and records it.

## Before handing the app to trainers

- Confirm UptimeRobot's alert contact is the intended developer address; do not treat the account owner's sign-in email as proof that the developer was added. The separate Worker `/health` monitor is already created.
- Rotate the Apps Script mail secret shown in the earlier screenshot. Keep the same new value only in Apps Script Script Properties and the Cloudflare Worker secret. The signed `HEALTH_MAIL_*` path is ready and takes precedence, with the legacy path kept temporarily for a safe cutover.
- Check **Developer Settings → Diagnostics** for the last gateway check, disk free, and recorded email-delivery state. A green website monitor alone is not a complete service check.

