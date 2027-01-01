# Trainer WhatsApp follow-ups

Member reminders, trainer collection, and member receipts are separate actions. The gym number sends consented reminders to members. A member’s “I paid” message can reach the review queue, where a signed-in trainer verifies the actual payment. It cannot change a balance or send a receipt on its own. Recording a confirmed payment creates a ledger receipt and queues the channels the member agreed to use. Renewal remains a separate action.

## Trainer workflow

1. Open **Trainer WhatsApp due list** from the trainer dashboard. Enter your personal WhatsApp number, copy the one-time `FW LINK` code, and send it from that personal number to the gym’s linked WhatsApp chat. Check verification in GymOS. A code is usable for 15 minutes and is bound to the number entered by the signed-in trainer.
2. Request today’s list or opt in to the separate daily schedule at 9 AM India time. The gym sends the list to the verified trainer phone with names, phone numbers, outstanding amounts, and due dates. It covers overdue fees and the next two days, in due date order. The list is a snapshot. Delivery segments have stable IDs for retries and expire at the end of the gym’s local day.
3. Open a member’s review link, sign in, and record the amount actually received in Payment Desk. If the member hasn’t paid, leave their balance open. The free gateway uses links and typed replies. Native interactive WhatsApp buttons need a separate Business Platform integration.
4. To record from the trainer’s own WhatsApp after checking the actual payment, use `FW PAID <code> <amount> <CASH|UPI|CARD|BANK|OTHER>`. Use `FW DUE <code>` to mark the item reviewed and leave the balance due. Use the app for past-dated collections or when a balance changed since the list was generated. A repeated reply returns the prior outcome without a second payment.

## Operational boundaries

- The incoming command requires a private gateway webhook, the verified sender phone, a code issued for that trainer and workspace, and the current member balance and plan date. No payment is inferred from chat text. A full or partial collection uses the same transactional payment routine as the trainer dashboard.
- New WhatsApp receipts use a short greeting and a PDF with the receipt number, member reference, amount, date, and payment method. The gateway renders it from the saved receipt fields and uses the same delivery key across retries. Queued receipts from before the upgrade keep their previous text payload and key. Trainer notes stay out of member-facing documents.
- Daily due lists are separate from monthly reports and start off. If WhatsApp sending is paused, the daily job cannot send. For a production smoke test, use synthetic fixtures and the approved destination only. Never put actual member names or phone numbers in a test message.
- Deployment order: apply the migration, upload the gateway and its locked dependencies, restart it without touching its data folder, deploy the Worker, then promote the frontend. Check the authenticated PDF endpoint before enabling live sending.
