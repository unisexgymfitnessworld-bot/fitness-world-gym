# Fitness World production audit — 1 January 2027

## Result

The code and database workflow checks pass, and the frontend deployment is Ready. Client handoff is **not yet fully verified** because the live WhatsApp gateway is disconnected and no trainer WhatsApp number has completed verification. No gym member data was deleted.

## Number and payment routing

- Vijay's trainer setting contains the supplied number ending **0019**. The developer alert setting contains the separate number ending **7119**. The developer number is not in trainer follow-up settings.
- The extra Veda trainer account still has an unverified, disabled test number ending **7955**. It cannot receive scheduled due lists or monthly reports.
- The Worker accepts only `FW LINK` as a trainer chat command. `FW PAID` and `FW DUE` are rejected.
- Migration `202701010003_trainer_replies_link_only.sql` removed the database function's legacy paid/due branches. A trainer WhatsApp reply can no longer create a payment receipt even through the service-role RPC. Payments remain manual in GymOS.
- Due digests exclude deleted and suspended members, include overdue and upcoming renewals, and repeat on later days until the trainer updates the member in the app. A given day's delivery is deduplicated.

## Checks performed

- Worker tests: **39 passed**. Frontend unit tests: **10 passed**. API contracts: **5 passed**.
- Desktop browser tests: **8 passed, 1 mobile-only skipped**. Mobile browser tests: **8 passed, 1 desktop-only skipped**.
- Frontend and backend type checks and production build: passed. Production Vercel deployment: Ready; public site returned HTTP 200.
- Eight rollback-only SQL workflow tests passed against production: trainer follow-ups, ownership, trainer recovery, reminders, payment claims, WhatsApp-only receipts, monthly reports, and gym settings. No synthetic member or receipt remained afterward.
- Production database function inspection confirmed the link-only guard and no payment-recording branch. Direct consent-trigger execution was revoked from anonymous and authenticated roles in migration `202701010004_restrict_consent_trigger.sql`.
- Production dependency audit: no reported vulnerabilities. Cloudflare Worker bundle dry run passed with Wrangler 4.177.0.
- The reset-password form and client validation now accept the current 6-digit code and longer codes up to 10 digits, so increasing the Supabase email OTP length will not break the form. This frontend change was built and deployed to production; the live alias served the new JavaScript bundle with HTTP 200.
- The public production login page was inspected visually. Automated desktop and 320px/mobile tests checked member register layout, lifecycle, forms, navigation, focus, and overflow. An authenticated production UI session was not available for a full live visual walkthrough.
- A previous verification email to the supplied address was accepted by Apps Script and observed in the inbox. Production outage email records show sent delivery to developer and trainer addresses.

## Remaining production conditions

- Latest gateway health row: **disconnected**, with an open incident. The queued developer WhatsApp outage alert waits for reconnection; email outage alerts were sent. A disconnected WhatsApp sender cannot deliver its own outage alert.
- Trainer number **0019 is saved but not verified**. Both trainer settings have daily delivery off. Monthly WhatsApp report setting is on, but it requires a verified trainer recipient, so no monthly report can currently be delivered.
- The currently saved 212 non-deleted members are expired and due. When a trainer verifies the number and daily lists start, the existing records will be included until updated or removed by the gym. This audit did not delete or change those members.
- Supabase email OTP length was raised to **8 digits** and the minimum password length to **12 characters**. The Auth API confirmed both settings, and the security advisor no longer reports a short OTP. Leaked-password protection remains disabled: the Supabase API returned HTTP 402 because this project must be on a Pro plan to enable it. The direct database-function execution finding was fixed.
- The Apps Script shared secret was visible in a user-provided screenshot. Rotate it in both Apps Script and the Worker before treating the mail endpoint as secret again.
- SMSGate credentials are not configured in the global settings; the user said they will supply them separately. No live SMS delivery was claimed.

## Handoff gate

Reconnect the gym WhatsApp session, verify Vijay's trainer number using the link reply, then confirm a safe due digest and monthly report delivery. A Supabase Pro upgrade is required to enable leaked-password protection before claiming a full production security sign-off.

## Login design addendum

- The generated real-life trainer image is the main login illustration. The small cartoon mark was removed from the login welcome line and the same trainer image now appears in the desktop sidebar.
- The login spacing is tighter and the welcome panel now gives a compact preview of members, payments and visits. The Fitness World banner remains on login.
- The login and dashboard hero use the gym banner. A later CSS rule had hidden the dashboard background; that rule now preserves the banner beneath the brand-tinted overlay.

## UI and spreadsheet-import final addendum

- Excel `.xlsx`, `.xls`, and CSV member sheets are supported with a downloadable Excel template. Imports validate required fields, date values, fees, phone numbers, duplicate name/phone pairs, and cap input at 10 MB / 500 rows. Opt-in flags default to false.
- A dated and valid paid amount becomes a payment receipt for that member. Missing, invalid, or future payment dates stay pending so monthly collection totals are not given invented dates. Attendance/renewal-history import is not part of the member-sheet format; use the GymOS backup workflow for complete history.
- Code review found the old import path used the couple-only bulk route. The import now creates standard profiles through the single-member idempotent route, with at most five requests in flight, and keeps failures retryable.
- SMSGate Settings save credentials encrypted and scoped to the gym. A Worker integration test verifies save → decrypt → authenticated SMSGate request → provider request ID and confirms the password is absent from the API response. This is a mock provider test; no real SMS was sent.
- Final checks: frontend unit tests **16 passed**; desktop browser tests **10 passed, 1 mobile-only skipped**; mobile browser tests **10 passed, 1 desktop-only skipped**; Worker tests **39 passed**; API contract tests **5 passed**; frontend/backend/MCP type checks and production builds passed. Production dependency audit reported **0 vulnerabilities**.
- The final Vercel deployment is Ready at `dpl_8t9R5zsusHQYDj5AeSTpxSLANWMD`. The production app, generated trainer image, and gym banner each returned HTTP 200.

## Live service status at handoff

- The frontend changes are deployed. No Worker source or database migration changed in this final pass.
- SMSGate delivery has not been exercised with a real account, password, device ID, and online device. The gym WhatsApp gateway remains disconnected and the trainer WhatsApp number remains unverified per the earlier production inspection. Actual SMS/WhatsApp delivery therefore remains dependent on those live settings and device/session checks.

## Final UI and import pass

- The login welcome panel now places the real gym banner below the gym mark and above the welcome copy. The trainer image sits after the feature chips on small screens. Production screenshots at 320px, 390px, and 1440px showed no page-width overflow; the banner remained above the copy and all feature labels fit.
- Overview now surfaces active members, payment follow-up count plus open balance, renewals due in the next seven days, and payments received this month. The existing membership, plan, and collection charts remain below these owner metrics.
- Google Sheets CSV and Excel import now shows required and optional columns in the app. Required columns are name, phone, age, gender, weight, height, goal, plan, membership start, plan renewal date, and fees; join date may be omitted and falls back to membership start. Import accepts only sheets. Full backups use Settings → Restore gym records, which preserves attendance, receipts, renewals, and closure dates. A spreadsheet payment is recorded as a receipt only when a valid real payment date is supplied.
- Full member-register CSV now exports the stored membership due date, so importing it does not replace that date with a display-only `N/A` value.
- Latest verification: 17 frontend unit checks passed; E2E had 11 passed and one device-specific case skipped. The login layout check covered 320px and 390px. Frontend/backend/MCP type checks and frontend/backend builds passed. Worker tests: 39 passed; API contracts: 5 passed. Vercel install audit reported zero vulnerabilities.
- Final deployment to the existing `frontend` Vercel project completed as `3vWHvPDnFeMhzJ3ujABZTo9ZyJVh`; `fitness-world-gymos.vercel.app` served HTTP 200 and the built JavaScript, CSS, gym banner, and trainer image returned HTTP 200.
- No member records, payment records, WhatsApp messages, or SMS messages were changed or sent during this pass.

## Production handoff status

The UI and spreadsheet workflow changes are deployed. Messaging and full production security still depend on the existing external conditions listed above: WhatsApp reconnection and trainer verification, real SMSGate credentials/device availability, Supabase leaked-password protection, and rotation of the exposed Apps Script secret. This pass did not exercise those live integrations.

## Monitoring and operator handoff addendum

- UptimeRobot now has an active five-minute HTTP monitor for `https://fitness-world-gymos.vercel.app/`. Email alerts were enabled during setup; no test email was sent. The developer alert contact is not confirmed in the UptimeRobot account.
- That monitor checks the public website only. An independent UptimeRobot monitor for the Cloudflare Worker `/health` endpoint has not been created. The Worker still performs its own ten-minute VPS gateway/disk checks while it is running.
- The Apps Script project list did not render in the authenticated browser session, so the exposed mail secret has not been rotated. The signed `HEALTH_MAIL_*` Worker path is implemented and takes precedence once both Apps Script and Worker secrets are cut over; legacy configuration remains active until then.
- Latest code verification after the health-mail changes: Worker tests **41/41 passed**, typecheck passed, and the deployed Worker health endpoint returned HTTP 200. The existing production Vercel site remains at HTTP 200.
- [Member and trainer workflow guide](MEMBER_AND_TRAINER_WORKFLOW.md) documents the current member, payment, attendance, reminder, import, renewal, suspension, backup, and outage workflows.
