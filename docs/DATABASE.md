# Database Design and Connection

## Provider and access

Supabase PostgreSQL/Auth is the application's database and identity provider. Production Worker uses the Supabase REST/Auth endpoints with server-only secrets; Express services use the Supabase client. The frontend uses Supabase Auth with a publishable/anon key and calls the GymOS API for member records. Do not add direct browser writes to tables protected for service-role-only business operations.

Required configuration locations:

- Frontend build: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` (legacy `VITE_SUPABASE_ANON_KEY` currently accepted), `VITE_API_BASE_URL`.
- Worker secrets: Supabase URL, public key needed for token validation, service-role key, allowed frontend origins, and optional notification credentials.
- Local Express: `.env` values described in `.env.example`. Database password belongs in environment/secret manager, never in source.
- Direct SQL migration runner: backend `npm run migrate` requires `DATABASE_URL`, discovers migrations in filename order, tracks SHA-256 checksums in the private `gymos_meta.schema_migrations` ledger, applies each file transactionally, and holds an advisory lock. Use `npm run migrate -- --dry-run` to preview, or pass a filename to apply pending migrations through that point. Existing databases without a ledger must be inspected and explicitly adopted with `--adopt-through <last-verified-file>`; adoption records checksums but executes no SQL. TLS is required by default; `DATABASE_SSL_MODE=disable` is accepted only for localhost development databases.

## Schema inventory

The ordered migration set evolves these core entities (exact columns are in migrations):

| Table | Purpose | Ownership / relationship |
| --- | --- | --- |
| `members` | Current member profile and membership/payment snapshot | `owner_user_id → auth.users`; trainer + current dates/payment/status |
| `payment_receipts` | Immutable-ish money collection ledger | `member_id → members`, `owner_user_id`; receipt and payment idempotency keys plus financial request payload |
| `renewal_history` | Prior/new plan event history | `member_id → members`, `owner_user_id`; renewal idempotency key/payload |
| `attendance` | Member visits and optional weight | `member_id → members`; owner inferred/validated through member |
| `gym_closures` | Trainer's named non-attendance dates | `owner_user_id → auth.users`; unique owner/date |
| `notification_consent_events` | Audit history of per-channel reminder permission changes | Member and trainer owner; direct table access is revoked |
| `notification_deliveries` | Idempotent scheduled reminder outcome, retries, and provider status | Owner/member/type/channel/date key; accessed through narrow security-definer RPCs |
| `whatsapp_payment_claims` | Deduplicated inbound payment claim and trainer review/receipt link | Canonical workspace owner, unique WhatsApp provider message ID, optional matched member; service-role RPC only |
| `trainer_account_provisioning_reservations` | Short lease used to serialize account creation at the one-developer/two-trainer limit | Role-scoped advisory lock and reservation ID; direct table access revoked |
| `notification_message_events` | Manual and payment-receipt SMS/WhatsApp outcomes for trainer activity totals | Owner/member/channel/outcome; no message body or phone number; service-role RPC only |
| `system_config_settings` | Integration/feature configuration | Sensitive values are service-role-only; protect and redact |
| `whatsapp_sessions` (if enabled by migration) | Persisted WhatsApp gateway session material | Never expose through trainer API/logs; restrict storage and retention |
| Supabase `auth.users` | Trainer/developer identities | Role in trusted `app_metadata`, not user-editable metadata |

## Relations

```text
auth.users (trainer)
  ├── members.owner_user_id
  │     ├── payment_receipts.member_id + owner_user_id
  │     ├── renewal_history.member_id + owner_user_id
  │     └── attendance.member_id (tenant resolved through member)
  ├── gym_closures.owner_user_id
  ├── notification_consent_events.owner_user_id + member_id
  ├── notification_deliveries.owner_user_id + member_id
  ├── whatsapp_payment_claims.workspace_owner_user_id + member_id (nullable until matched)
  ├── notification_message_events.owner_user_id + member_id
  └── system_config_settings / integration configuration
```

## Indexes and constraints already present or expected

- `members.owner_user_id` for every trainer-scoped list.
- Foreign keys from receipts/renewals to members and owner IDs; cascade/retention behavior should match product retention policy.
- Unique registration number and receipt number to prevent collisions.
- Unique `(owner_user_id, idempotency_key)` for payment/renewal where key is non-null. Payment replays compare member, paid date, amount, and method; key reuse with different financial details conflicts.
- `gym_closures(owner_user_id, closure_date)` index and unique key.
- Plan/status/payment/date constraints for supported enum values, nonnegative fee/balance, and amount ranges.
- Add/verify compound indexes for observed list paths, such as `(owner_user_id, membership_due, status)` and `(owner_user_id, payment_status)` if `EXPLAIN ANALYZE` justifies them.

Do not add indexes speculatively to a live database; inspect actual query plans and write volume.

## Row-level security and grants

- Enable RLS for user-facing tables. The current design intentionally has service-role-only access for some protected tables; only trusted backend/Worker uses service-role credentials.
- `gym_closures` migration denies direct anon/authenticated table access and grants service role; API handlers derive owner ID from validated identity.
- Reminder consent, delivery, and manual message ledgers deny direct table access, including service-role table grants. Worker and Express use narrow owner-scoped RPCs; trainer identity comes from the verified session.
- Security-definer RPCs set a safe `search_path`, revoke execution from public/anon/authenticated where appropriate, and grant only to `service_role`.
- Validate the full migration chain's policies and grants on a fresh Supabase project. A service-role key bypasses RLS; API code must still scope every request.

## Core transaction boundaries

- **Create:** validate all members and require a trainer owner ID; `create_members_atomic` inserts member(s) and any initial payment receipt in one transaction.
- **Collect:** `collect_member_payment_atomic` locks the request and member, requires the API's idempotency UUID, rejects invalid values, and stores member/date/amount/method as the replay fingerprint. Same key with changed financial details conflicts; an identical retry returns the original receipt. Migration `202612260001_payment_idempotency_payload.sql` backfills fingerprints for earlier keyed receipts.
- **Renew:** `renew_member_atomic_idempotent` locks member and serializes by owner/key; validates same-key replay payload; updates current plan, carries opening balance, inserts renewal history and optional receipt.
- **Attendance:** atomic check-in requires a trainer owner ID and strictly matches it to the member; a DB trigger blocks Sunday and owner-specific closure dates.
- **Reminder delivery:** claim validates owner, membership state/date, and per-channel consent under a member lock; finish stores a sanitized provider outcome. Retryable outages use durable exponential backoff; due reminders can catch up for seven days. WhatsApp uses the delivery UUID for gateway-side deduplication. Ambiguous outcomes stop automatic resend. Manual send outcomes are logged without message text or phone numbers.
- **WhatsApp claim intake:** the gateway posts a payment-like direct message to a strong-token Worker endpoint. `receive_whatsapp_payment_claim` deduplicates by owner/provider message ID and only pre-matches exactly one member phone. `review_whatsapp_payment_claim` locks the pending row, validates trainer-supplied receipt details, calls the idempotent receipt RPC, and updates the claim in one transaction.
- **Weekly open-balance reminders:** `claim_notification_delivery` accepts `balance_overdue` only for a positive current balance and seven-day slots starting seven days after the current membership due date. It shares existing consent, owner, lease, retry, and unique-key rules.
- **Account cap reservation:** `reserve_trainer_account_slot` serializes account-role reservations with an advisory lock; an ambiguous Supabase Auth create keeps its lease until expiry to avoid over-provisioning. The Auth operation still spans a separate system, so staging must verify race and timeout behavior.

## Seed data

- `frontend/src/lib/sampleData.ts` is preview-only and not production seed data.
- `backend/src/scripts/seedTrainers.ts` provisions Supabase Auth accounts using environment values; set trusted app metadata role explicitly. Never commit a password or run with demo credentials.
- For disposable DB integration tests, seed synthetic trainer A/B, member, receipt, renewal, closure, and attendance fixtures; use random IDs and teardown/reset the disposable database. Never seed real member/health/payment details into tests.
- `supabase/tests/ownership_rpc.sql` is a rollback-only owner-context regression check. Run it only after applying all migrations to a disposable database: `psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f supabase/tests/ownership_rpc.sql`.

## Migration procedure

1. Back up/confirm restore point and inspect current schema/migration state.
2. Review the target SQL and verify it is forward-only, safe for existing data, and has grants/policies/rollback guidance.
3. Apply all missing migrations in lexical order on disposable staging; run schema/RPC/ownership tests.
4. Apply to production through a controlled migration process; record filename, checksum, actor, timestamp, result.
5. Deploy Worker/API, then frontend. Monitor errors and preserve old-compatible behavior during rollout.

`backend/src/scripts/runMigration.ts` tracks migration history/checksums and applies pending files in order. It has no automatic rollback; restore from a verified backup or write a corrective forward migration. Existing schemas must be reviewed before explicit ledger adoption. This work verified the complete chain on a disposable local PostgreSQL 16 database; no staging or production database was migrated.
