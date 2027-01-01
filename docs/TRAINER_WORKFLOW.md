# Trainer workflow and business rules

This document describes the rules the application uses from member registration through payment follow-up and renewal.

## 1. Add a member

The trainer records the member’s contact details, training and health notes, plan, start date, fee, and any initial collection. The plan choices are 1, 2, 3, 6, or 12 calendar months, or a custom end date. The trainer enters the agreed fee; choosing a plan does not invent a price or charge the member.

If the member pays part of the fee, the app records that amount as a receipt and keeps the unpaid balance visible. If the trainer adds a couple membership, the two member records and their initial receipts are created together.

## 2. Record a visit

A check-in is accepted only when the member has an active, non-deleted membership covering that visit date and they do not already have a visit for that date. Future dates are rejected. Sunday check-ins and trainer-entered public holiday or special closure dates are rejected by the database as well as the interface.

Gym closure days do not pause or extend memberships. Plans continue to use their calendar start and end dates.

## 3. Collect money

Every collection is an immutable receipt with its date, amount, method, and note. Payment status follows the receipt ledger. The trainer must first verify cash, UPI, card, or bank transfer in the external payment channel; GymOS records the trainer’s entry and does not verify a bank or UPI transaction. If a member has an older unpaid balance when their plan is renewed, that balance carries into the new cycle instead of disappearing. The dashboard’s balance queue uses the amount still owed, including older debt.

Payment retries with the same request key do not create a second receipt. Editing the payment details creates a new request key.

## 4. Follow up and remind

The dashboard’s trainer queue can show more than one action for the same member. An expired member with money still due appears in both the renewal and collection follow-ups. Each queue item offers a member profile action and a message action, with the remaining balance in payment copy.

The trainer records SMS and WhatsApp reminder permission independently for each member. Automatic reminders go out 3 days before a plan ends and again on its due date through each configured channel the member agreed to. A couple's permissions are recorded separately. The dashboard shows which channels are ready and how many messages were sent. Retryable gateway outages stay queued with backoff, and missed reminders can catch up for seven days. Uncertain sends ask the trainer to check with the member before trying again. A manual message never changes scheduled reminder status.

## 5. Renew a plan

The trainer decides whether a member renews. There is no automatic plan renewal or charge. The trainer selects the next plan and start date, confirms the fee and payment received, and submits. The database records the old and new period, carries forward any old debt, updates the member, and records any partial receipt as one atomic operation. A retried renewal request cannot add another renewal or receipt.

An active member’s next plan normally starts the day after the current plan ends. An expired member’s next plan starts today unless the trainer changes the start date. The new end date follows the selected calendar duration; custom plans use the trainer’s chosen end date.

## 6. Expiry and daily management

At the end of a plan, the scheduled expiry task marks the membership expired. While the dashboard is open, member records, recent attendance, payment summaries, closure dates, and reminder delivery issues refresh every 30 seconds and when the tab becomes visible again. The trainer queue surfaces expired plans, balances, upcoming renewals, and members who have not checked in recently. The trainer decides whether to contact, renew, suspend, or soft-delete the member.

## Data access

Trainer APIs scope member, receipt, renewal, attendance, and closure records to the signed-in trainer. Browser code does not receive service-role database access. Gym closure dates are stored per trainer; Sunday is the weekly closed day.
