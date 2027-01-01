# Fitness World workflow audit

Reviewed: 2026-12-30

This audit records the trainer workflows, source checks, and the verified state of the live rollout.

## Live rollout on 2026-12-30

- Supabase: backed up the application, auth, and migration schemas to a protected local archive. Restored the live application schema into a disposable database, rehearsed all four pending migrations, and passed the SQL suites for member creation, receipts, renewals, closures, workspace isolation, claims, reminders, and reports. The production database recorded all four migrations, from `202612290001` through `202612300003`.
- Migration history: the original hosted records use different version IDs from this checkout. The release used the project's fetched migration history in a separate working directory plus the four pending files. A dry run confirmed the exact list before application. Preserve the hosted history for subsequent releases.
- Shared workspace: linked both accounts with the trainer role. The workspace with 211 member records became primary, and the second workspace contributed 14 records. Verified one workspace, two trainer mappings, 225 member records, and no developer mapping.
- Cloudflare: deployed Worker version `e3bb4de5-0f5f-4854-a983-d174b89d4ff5` with the shared workspace and gateway credentials configured. Verified live health, CORS, and authenticated webhook behavior. The pre-release rollback version is `9fa56f4c-759f-4fc6-a3b8-1c460f200c50`.
- Vercel: the owner approved releasing the core app before live delivery. Production deployment `dpl_BoLn2HWWXMv1CxDJ6ifTCinw4UB7` now serves [Fitness World](https://fitness-world-gymos.vercel.app). Verified the homepage, password reset route, and production API origin. The previous deployment for rollback is `dpl_CL5HokqzaR72eS8BziP9eZoL28nm`.
- Live delivery: the WhatsApp VPS is a separate deployment. SMS needs Fast2SMS or Twilio settings, and email reports need a verified Resend sender and key. The 23 Worker tests and 5 browser tests passed, including the reminder retry and member lifecycle scenarios. Live provider delivery remains unverified.
- Gateway follow-up: local version `1.4.1` retries temporary WhatsApp server errors with the saved session and preserves the delivery ledger during a pairing reset. Inbound claims require a sender ID that represents a phone number. All 16 local gateway tests passed. The image still needs building and deployment on the gateway host.

## Release decision

The core release is live. The remaining gates cover trainer login smoke tests and live delivery from the configured providers.

The free WhatsApp host cannot provide a no-disconnect guarantee. The Worker keeps due report/reminder work in Supabase and retries after the gateway comes back. If Baileys loses authorization, an owner may still need to scan a new QR code.

## Intended trainer workflow

1. **Owner signs in.** The account is trusted by Supabase role metadata/configuration. Developer account provisioning allows one developer and two trainer accounts. A short database reservation now serializes concurrent account creation; ambiguous Auth failures keep the reservation until it expires rather than risking an extra account.
2. **Developer links both owners.** After migrations, choose the real primary and secondary trainer accounts in Developer Settings. The operation validates both roles and migrates the existing member, receipt, renewal, closure, consent, delivery, and message-event rows to the canonical owner. It refuses idempotency-key collisions and does not include the developer account. Never guess account IDs or select based on phone number.
3. **Owner adds a member.** Set identity, plan dates, fee, and communication consent. An amount collected at signup is recorded as a receipt. The app shows current plan, recorded collections, and remaining balance independently.
4. **Owner records attendance.** Sunday and named gym closure dates block check-in. Calendar plan dates continue through closed days; attendance closure does not extend the plan.
5. **Owner collects money.** Cash/UPI/bank transfers are verified outside GymOS and recorded as a receipt. Partial collection stays partial; each receipt is idempotent. Renewals are explicit, preserve history, and carry outstanding balances according to the existing atomic RPC.
6. **Worker sends reminders.** Renewal reminders and weekly outstanding-balance reminders use per-member SMS/WhatsApp consent and durable per-channel delivery records. Balance follow-ups begin seven days after membership expiry and repeat weekly. A sleeping Worker or gateway catches up the latest scheduled reminder without sending a burst of old weekly messages. Retryable failures are queued; ambiguous outcomes require review.
7. **Owner reviews monthly results.** After enabling the report in Settings, the Worker snapshots current member balances and receipts for that period on the last day of the month at 9:00 AM IST. Email is queued separately for both linked owner emails; WhatsApp is queued to the configured owner destination using the gym's connected sender. Queue keys prevent duplicate segment creation. A sleeping Worker/gateway can delay delivery; saved report period/outbox state allows catch-up after recovery.
8. **Member sends “paid” to the gym WhatsApp.** The gateway persists recognized inbound text and retries delivery to an authenticated Worker webhook. The Worker deduplicates by WhatsApp message ID and matches the sender phone to exactly one active gym record. Unmatched or duplicate phone matches stay unassigned. No claim changes the ledger.
9. **Owner reviews the claim.** The Dashboard review queue shows message, sender, match, and open balance. A trainer checks bank/UPI/cash externally, chooses the member, enters the confirmed amount/method/date, then approves. One atomic RPC creates one idempotent receipt and marks the claim approved. A rejected claim stays out of the payment ledger. Both owner accounts share the same queue.
10. **Owner inspects a member.** Profile shows receipt and renewal history, attendance/progress, and an SMS/WhatsApp delivery timeline.

## Workflow and release matrix

| Workflow | Source state | Local evidence | Release state |
|---|---|---|---|
| Add member, initial/partial payment, later receipt, renewal | Frontend and atomic database RPCs | Existing lifecycle browser/contract tests and local PostgreSQL payment checks | Staging API, RLS, concurrency, and real-ledger reconciliation required |
| Sunday/public closure behavior | Attendance is blocked; plan dates remain calendar-based | Migration and source checks | Verify real closure dates in staging |
| Two owner logins on one gym | Workspace mapping resolver, explicit developer link route, migration backfill | Migration 0001 was applied to a disposable local database; records preserved; repeated link moved no duplicate data | Run migration and link the correct accounts in staging; prove cross-login isolation |
| Manual/offline payment verification | Trainer checks external money then adds receipt | Existing receipt and idempotency checks | Provider is not integrated; the owner is the verifier |
| WhatsApp “I paid” claim and owner approval | Gateway inbound `messages.upsert`, persistent SQLite retry queue, signed Worker webhook, deduplicated claim table, owner-scoped review APIs and Dashboard queue | Worker inbound auth, dedup, phrase detection, cadence and workspace tests; gateway SQLite restart test; disposable PostgreSQL payment approval/duplicate/ambiguous-phone/account-cap scenario passed | Configure Worker owner UUID and shared gateway token, deploy gateway/Worker/UI, then stage-test inbound live messages and both trainer accounts |
| Renewal reminders | Consent-aware reminder outbox and gateway retry | Existing Worker recovery tests | Stage credentials, permissions, templates, and delivery |
| Repeating overdue-balance reminder cadence | Weekly from seven days after expiry; latest due date is caught up; consent, dedupe and retry share existing delivery outbox | Worker weekly date/catch-up tests and disposable PostgreSQL outbox claim test passed | Apply migration 0003 and stage-test with SMS/WhatsApp provider consent and a real expired open balance |
| Owner monthly report | Report settings, snapshot and durable channel outbox; both owners' email lookup; configurable WhatsApp destination | Migration 0002 applied locally; snapshot idempotency, queue/channel claim, owner history RPC, and service-role read grants exercised | Configure verified Resend sender or WhatsApp gateway and verify actual delivery/reconnect in staging |
| Per-member message history | Worker endpoint and profile timeline combine manual events with scheduled delivery states | Frontend typecheck/build and existing notification database structures | Apply migration 0002 and stage-test sent/queued/failed/unknown records |
| Sleep/recovery on free WhatsApp VPS | Supabase outbox persists while sender is offline; same delivery key reused on retry | Existing gateway outage/reconnect test; report due period has a scheduler test | Delayed sends can catch up. Session authorization, host uptime, and exact delivery time are not guaranteed |
| Dashboard receipt totals | Receipt ledger RPC uses date-window and owner filters | Existing dashboard activity/receipt tests and source review | Reconcile report/dashboard totals against staged records and validate selected month filter |

## Money and trust rules

- A chat saying “paid” is a claim. It must not write a receipt or mark a member paid.
- A claim with zero or multiple phone matches remains unassigned until a trainer selects the correct member. A trainer must enter the amount found in the external bank/UPI/cash record; text claiming an amount is never trusted.
- Manual payment status is based on a saved receipt after the owner checks the bank/UPI/cash record.
- Inbound claims store the raw provider message ID for deduplication, preselect only one unique member phone, and require trainer review before calling the standard idempotent receipt RPC. Multiple phone matches or no match remain unassigned until a trainer chooses the member.
- Dashboard “collected” totals come from `payment_receipts`. The open balance comes from each current member's balance ledger. Do not infer collected amounts from membership status or message content.
- Worker and Express still implement overlapping business logic. The Worker is the documented production API; contract coverage is partial, so Express is not an independent production authority.

## Local verification performed for the new source changes

- Workspace migration 0001 was applied to a disposable local PostgreSQL database; both owner rows mapped to one owner, member/receipt/closure/consent/delivery/message rows were preserved, receipt-number collision was resolved deterministically, and a repeated link was idempotent.
- Owner report migration 0002 applied to the same scratch schema. Snapshot idempotency, receipt/balance totals, delivery deduplication, channel-filtered claims, retry state, member history RPC, and service-role read grants passed `supabase/tests/owner_monthly_reports.sql`.
- Monthly schedule tests cover IST 9:00 boundary, leap February, no mid-month send, overdue catch-up, and invalid period rejection.
- Final local checks: 5 Playwright E2E, 7 frontend unit, 23 Worker, 3 API contract, and 13 WhatsApp gateway tests passed. Frontend/backend/MCP typecheck and frontend/backend production build passed. Gateway syntax checks passed. Migration 0003 and `supabase/tests/payment_claims.sql` passed in an isolated local PostgreSQL database with a minimal Supabase-shaped schema; the scratch database was dropped afterward. This is not a live Supabase/RLS or provider test.

## Remaining gates

1. Smoke-test the hosted app with both trainer logins and confirm the developer cannot see their member records. The isolated database rehearsal and browser tests covered member creation, partial receipts, renewal, and attendance closures.
2. Configure Fast2SMS or Twilio and run a live test with a consenting test recipient. Configure `RESEND_API_KEY` and `OWNER_REPORT_FROM_EMAIL` if the owners want email delivery.
3. Deploy the WhatsApp gateway, pair the gym number, and set the actual owner destination in Settings. Use the Worker webhook URL and the matching private gateway token, then test claim intake, reminder delivery, and queue recovery after restart.
4. Send a controlled monthly report through the configured channels. Verify the report totals, recipient list, delivery history, and retry behavior.

## Follow-up fixes verified locally

- Editing a profile can no longer replace a newer payment, balance, plan, or membership status. A failed workspace lookup stops the request so it cannot select a trainer's personal workspace by accident.
- A signup retry with the same request key returns the original member or couple and preserves the original receipt. Booking the next plan early keeps check-in open through the current eligible term and rejects duplicate renewals. Gym closures still affect attendance only.
- New ledger receipts can queue a WhatsApp copy with separate consent. Shared phone numbers use the trainer's manual receipt flow. A changed number resets messaging permissions. The gateway uses the same delivery ID on retry, and the profile shows delivery status with a printable receipt.
- The dashboard distinguishes members who made a payment from fully settled members. The profile shows the current plan fee, payment toward that plan, and any balance from previous plans.
- Weekly balance reminders keep following a carried balance from the previous plan's recorded expiry. The database checks the current ledger and channel consent again at dispatch. Where historical debts are stored as one total, it uses the most recent previous plan expiry. Once the carry is settled, the new plan's unpaid balance follows its own expiry.
- Migrations `202612300004` through `202612300007` were rehearsed against a disposable schema restored from the live schema backup before the follow-up rollout below.

## Follow-up production release on 2026-12-30

- Verified a fresh restricted PostgreSQL backup before applying migrations `202612300004` through `202612300007`. The hosted migration dry run now reports no pending files.
- Cloudflare Worker `6311ba76-7f32-43ae-884e-8c44e157c06c` is live. Roll back to `e3bb4de5-0f5f-4854-a983-d174b89d4ff5` if needed.
- Vercel deployment `dpl_4VmDpqxPvWxUfNfBsMyuNkTSotaf` is live. The staged build was checked against the expected API and public Supabase settings before promotion. Roll back to `dpl_BoLn2HWWXMv1CxDJ6ifTCinw4UB7` if needed.
- The hosted login and password-reset pages rendered without client errors. A rollback-only production database check verified both trainer mappings, retry-safe member signup, partial collection, renewal with a carried balance, and attendance before a renewal and across closures. The test rolled back all synthetic rows and used one registration sequence number.
- The gateway runs on Altare's free Node.js 22 server in Singapore at [the gateway HTTPS address](https://fitness-world-gateway.go.altare.global). The same application files run from the server's persistent home directory and keep SQLite in the `data` subdirectory. Process health, a token-protected pairing QR, and the live Worker webhook were verified.
- The gym phone was paired successfully. A single-recipient test used the production reminder claim and completion functions, then rolled back its synthetic member and delivery rows. WhatsApp accepted one test reminder. The gateway reconnected after a graceful Altare restart without a new QR, replay returned the original WhatsApp message ID, and the same key with changed content was rejected.
- A separate rollback-only production test verified payment-claim matching, duplicate intake, cross-workspace review isolation, owner approval, receipt queueing, repeated approval and rejection. The test made no outbound requests. A real reply from the approved test phone is the remaining inbound transport check.
- Outbound automation remains paused after the single-recipient test. Live SMS and email delivery require production provider credentials.
- Follow-up sample receipt and monthly report delivery tests used only the authorized test number. Both queues recorded successful sends and returned the original message ID on replay. The monthly snapshot reconciled one synthetic receipt of ₹400 and an outstanding balance of ₹600. All synthetic database rows were rolled back. These results confirm WhatsApp accepted the sends; handset receipt confirmation remains with the test recipient.
- The owner requested that monthly scheduling stay off until a permanent report destination is provided. The current database has no enabled report schedule and no recorded member messaging consents. Activation requires those actual preferences. The real phone-to-gateway payment-claim reply is still pending.

## Authenticated production account checks

- Created temporary test sessions for the two existing owners and the developer through the authorized Supabase admin authentication flow. Closed the browser contexts and signed out the temporary sessions after the checks.
- Both owners loaded the production member API, trainer dashboard, member profile and Payment Desk. Their member ID sets matched. Both accounts could read the payment-claim queue and saw monthly reports disabled. Trainer sessions were denied access to developer account management.
- The developer session loaded the production console and was denied access to the trainer member endpoint.
- Rechecked the gateway and found it connected. Monthly reports remain off and automatic WhatsApp dispatch remains paused. The controlled reply containing `FW TEST 7462` had not reached the pending claim queue at the final check. Completing that transport check needs a real reply from the approved test phone.
- SMS provider credentials are absent from production configuration. Email report provider credentials were also absent in the prior release check. Live provider tests require those configured accounts and credentials. No additional outbound messages were sent during these account checks.

## Inbound reply follow-up

- The reported original reply was absent from both the approved phone's production claims and the gateway's inbound queue. A restricted startup probe confirmed the test phone differs from the linked gym account. The probe recorded only booleans and queue counts, and the normal launcher was restored.
- Found and fixed a sender-resolution gap. For a direct linked-device identifier without an alternate phone JID, the gateway now checks Baileys' cached phone mapping. Phone identifiers are strictly validated and device suffixes normalized. Group messages, outgoing messages and identifiers without a verified phone mapping remain outside automatic matching.
- All 19 gateway tests passed, including cached mapping, alternate/direct phone normalization and group/unknown sender cases. Verified the two deployed source files against local checksums, restarted Altare and confirmed recovery with the saved session. The metadata of the original skipped reply is unavailable, so its exact rejection reason remains unconfirmed.
- Sent one fresh reply-test prompt to the approved test phone. Monthly reports and automatic dispatch retain their disabled state. Receipt and report samples from the earlier tests remain synthetic.
- The controlled reply had not appeared during the post-deployment polling window. A new reply after the fix is still required to confirm the real inbound path. The gateway remained connected at the final readiness check.

## Receipt channel release on 2026-12-31

- Production Supabase now records `202612310001_member_receipt_channels.sql`. The release recovered the hosted migration files into an isolated working directory, applied only that pending migration, and confirmed the next dry run reports no changes. A fresh restricted backup of the application, auth, and migration schemas was checked with `pg_restore`. The migration and six SQL suites passed on a disposable copy of the hosted application schema and grants.
- Cloudflare Worker `fb35c2ad-9f10-4f01-8dc0-b3ea4245fd41` handles immediate receipt dispatch and scheduled retries. The previous Worker is `6311ba76-7f32-43ae-884e-8c44e157c06c`. Use Wrangler 4.177.0 or newer with a supported Node.js runtime to preserve the existing Durable Object export configuration.
- Vercel deployment `dpl_CiqbwdbFB7Zcxo9aD8Yq2zvzaCfH` is live at `fitness-world-gymos.vercel.app`. The previous frontend is `dpl_86brMRthXed91FZ7erWcYsGE2mYW`. The frontend declares its Node.js type dependency and requires the production API URL, Supabase URL, and client auth key at Vercel build time. The hosted build uses the existing Vercel settings. Browser checks before and after promotion confirmed both trainer accounts share the same workspace and receipt history, display the gateway as connected, and show consent for each receipt channel off by default.
- The printable receipt is saved for every recorded payment. The three automatic channels require their own member permissions and configured senders. A WhatsApp payment claim still needs the trainer to verify and record the payment before a receipt is issued. Queued receipts protect against duplicate sends and suppress old or shared contact destinations.
- Live checks confirmed the gateway is connected, the monthly schedule remains off, and automated WhatsApp dispatch is paused. Replaying the prior approved test reminder and receipt returned the original message IDs. A synthetic signed payment claim appeared for both trainers and was rejected with no receipt. The actual handset reply has not been verified. SMS and email require production provider credentials before live delivery can be tested.

### Live receipt retest

- The production payment function recorded one synthetic ₹100 partial payment with a ₹900 balance and returned the same receipt when the payment request was replayed. Its WhatsApp queue produced only the approved test recipient. The live gateway accepted the clearly labeled receipt `FW-R-TEST-69E34BDD`, and replay returned the original WhatsApp message ID. The delivery was marked sent in the test transaction, which was rolled back. No synthetic member or receipt remained.
- A live browser session opened an existing receipt from a trainer profile. Its print view matched the saved receipt number and amount and rendered as a PDF in memory.
- Both the production claim history and gateway queue were checked. The handset reply was absent at the time of the check. Monthly reports were off, automated WhatsApp sends were paused, and the production SMS and email providers were unconfigured.
- The test recipient confirmed receipt on the phone and sent the exact test reply. The follow-up found no matching production claim and no pending gateway entries. The deployed gateway source and webhook target matched the expected configuration. Both message filters recognized the exact reply in a simulated direct chat. The live inbound issue remains unresolved.

### Trainer follow-ups and PDF release

- Supabase migration `202612310002_trainer_whatsapp_followups.sql` adds trainer phone verification, a separate due-list outbox, short-lived reply actions, and PDF receipt snapshots. A member message can create a review claim; only a trainer acting in the signed-in app or from their verified WhatsApp number with an issued action code and reviewed amount can record funds. The database tests verified the sender boundary, list ordering window, amount validation, receipt creation, and replay protection.
- Worker `798adcab-5700-400e-bc42-2a9dda0434a6` and frontend `dpl_EVAcD5zEn6CvR1dXSVWJz2iK4NVX` are deployed. Previous rollback versions are `fb35c2ad-9f10-4f01-8dc0-b3ea4245fd41` and `dpl_CiqbwdbFB7Zcxo9aD8Yq2zvzaCfH`. A fresh restricted database backup and gateway code backup were verified before deployment. The gateway recovered its existing WhatsApp session after restart.
- On the live gateway, one synthetic PDF receipt `FW-R-TEST-159CDDBC` was accepted for the approved test number. A retry returned its original provider ID. Synthetic ledger rows were rolled back. A live webhook test rejected a trainer `PAID` command without an issued action code. Outbound acceptance does not verify that the trainer phone can send a reply into GymOS.
- Both trainer accounts opened the verification controls before and after production promotion, and the signed-in review link opened the correct member Payment Desk. Monthly reports and daily due lists are off in production and general WhatsApp dispatch remains paused. Trainer phone linking and a real confirmation reply still need to be verified from the approved phone before enabling automation.

### Third trainer and gym settings release

- Promoted the existing verified third login to the trainer role and linked it to the established workspace. Its separate workspace owned no member, payment, renewal, or closure records. The guarded transaction granted access without moving or duplicating records. All three trainers returned identical member and receipt IDs and shared the same 212 non-archived members and 120 payment receipts.
- Production migration `202612310003_gym_settings_permissions.sql` adds the third trainer seat and shared reminder controls. Trainer Settings now shows gym access, linked trainers, the personal WhatsApp link, receipt provider readiness, and gym-level SMS and WhatsApp reminder switches. Monthly email reports support all linked trainers. Pairing and reset require linked trainer or developer access.
- Worker `405e92b2-5fc8-449d-912c-cca7f0c9e870` and frontend `dpl_BLPMitC6iKZKgzUXNUUrTwCmUBhY` are live. Rollback versions are `798adcab-5700-400e-bc42-2a9dda0434a6` and `dpl_EVAcD5zEn6CvR1dXSVWJz2iK4NVX`. A restricted database backup was verified before the access change.
- The local SQL and Worker checks covered seat limits, membership permissions, independent reminder pauses, provider readiness, and protected pairing. The production browser smoke check verified the three trainer logins and the new settings. No test message was sent during this release; monthly reports and automatic outbound WhatsApp sending remain off.

### Final production and recovery check — 2026-12-31

- Production migration history matches the local checkout through `202612310006`. Live read-only checks found 212 non-deleted members and 120 receipt rows. The gateway health endpoint returned healthy and its readiness endpoint returned connected. The app and Worker health endpoints returned HTTP 200.
- WhatsApp is configured as the receipt channel. Automatic WhatsApp reminders remain paused. Monthly reports are disabled and have no recipient configured. The daily trainer due list is disabled; no trainer phone is verified. The live payment-claim queue has 0 pending, 0 approved, and 2 rejected claims. The controlled handset reply still has not been proven to reach the claim queue.
- SMS has no production provider configured. Developer health-alert delivery is implemented for `digimartrix26@gmail.com`, but production email delivery is not configured because `RESEND_API_KEY` and `OWNER_REPORT_FROM_EMAIL` are absent. If the gateway disconnects, the Worker records an incident, but this account cannot yet receive the email alert.
- A protected Supabase custom archive at `tmp/backups/fitness-world-supabase-full-20261231.dump` (505,349 bytes, mode 0600) includes application, auth, and migration schemas. Its archive listing and decompression passed; a disposable local PostgreSQL restore returned the expected 225 total members, 120 receipts, 5 auth users, and 32 migrations. No member or payment data was changed by the restore drill. SHA-256: `6c245f3618635d53051487305a3262ebf1f9635500880234cc52eab6ac8e73cf`.
- Altare has a ready 31.6 MiB gateway backup and an earlier 31.9 MiB checkpoint. A nightly Altare backup schedule is enabled. Supabase reports WAL archiving enabled but no listed managed backups and PITR disabled, so the local tested archive and Altare snapshots are the current recovery points; managed point-in-time recovery is not available.
- Final local verification passed: frontend/backend production build; 8 unit tests; 34 Worker tests; 5 API contract tests; 7 browser E2E tests; 29 WhatsApp gateway tests and its check; and production dependency audits for the app and gateway with 0 reported vulnerabilities. Browser E2E ran in demo mode. No message was sent during this final audit.
- Release is **not fully verified for live operations**. The remaining blockers are inbound phone reply verification, linking a trainer phone before due-list use, configuring SMS only if needed, and configuring the Resend sender/key for developer incident emails. A WhatsApp session can still require a fresh QR scan after the provider revokes its linked-device authorization; the current connected status is a point-in-time check, not a no-disconnect guarantee. Monthly reports remain off as requested.

## Latest release — 31 December 2026
- Production frontend deployment frontend-1uw0ogwf8 is Ready: clearer dashboard, membership breakdown, restrained glass surfaces, mobile settings selector and compact member layouts.
- Worker tests: 35/35; demo browser checks: 7/7; SQL trainer payment verification and replay tests passed against isolated restored data. Scratch restore database removed afterwards.
- Migration 202612310007 applied: persistent WhatsApp incident outbox and daily trainer lists enabled after phone verification.
- Production verified: monthly reports ON; WhatsApp reminders unpaused; developer incident recipient 919360957119 stored.
- User confirmed QR regeneration after disconnect and refresh. Gateway health endpoint returned success.
- Outstanding: Vijay phone verification and live trainer payment round trip; Jaiga phone not supplied; permanent workspace reset feature remains unfinished. SMS configuration stays with user. Outage alerts through the same WhatsApp gateway wait until recovery. No claim of perpetual connection availability.

## Workspace reset and trainer setup release
- Added Settings → Shared gym access → Export or start fresh. Scoped JSON backup is mandatory; explicit typed confirmation and backup acknowledgement gate reset. A changed dataset invalidates its export digest. Active delivery leases block deletion.
- Reset removes the workspace’s member/attendance/payment/message/report records and pending delivery queues atomically; account and provider configuration stay available.
- Reset and stale export rejection passed on a disposable restored database, which was removed. Production reset was NOT invoked. Production counts verified unchanged: 225 member rows, 120 receipts.
- Vijay trainer phone 919677910019 saved, pending proof of phone ownership. Number changes from settings remain supported with re-verification.
- Real recorded disconnected incident queued for developer 919360957119; 1 pending alert verified. No outbound message was sent during this verification.
- Worker released f2d46113-d523-458f-a419-ff3f5b5ea944. Worker suite passed 35/35 again.

## Code and security review follow-up
- Re-ran 35 Worker, 29 gateway, 8 unit, 5 contract and 7 desktop demo browser tests; all passed. Type checks passed. Production dependency audits for workspace and gateway reported zero known vulnerabilities.
- Live unauthenticated data export returned 401. Public database tables checked all have RLS enabled. These checks are not a guarantee of zero security defects.
- Mobile profile action labels were hidden and caused accessibility/interaction failures. Made Print, Edit, SMS and WhatsApp labels visible on mobile; mobile suite then passed 7/7.
- Export omitted renewal history. Added migration 202612310009 to include it. No member data deleted.
- Important remaining workflow limits: plain “Paid”/“Name paid” is not parsed. Supported command requires FW PAID + action code + amount + method from a verified trainer. It collects an existing balance; membership renewal is a separate operation. Trainer digest currently includes positive balances due within two days, not zero-balance expiring memberships. Native WhatsApp reply buttons are not implemented.
- Reset removes operational DB records, not historical backup archives or messages already delivered to WhatsApp. Account/provider settings remain intentionally.
- Latest gateway readiness reported qr_ready; phone scan is still required. No outbound verification messages sent.
