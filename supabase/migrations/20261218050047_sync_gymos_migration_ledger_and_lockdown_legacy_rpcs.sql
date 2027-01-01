create schema if not exists gymos_meta;
revoke all on schema gymos_meta from public;
create table if not exists gymos_meta.schema_migrations (
  filename text primary key check (filename ~ '^[0-9]{12}_[a-z0-9_]+[.]sql$'),
  checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
  applied_at timestamptz not null default now(),
  execution_ms integer not null check (execution_ms >= 0),
  applied_by text not null default current_user
);
insert into gymos_meta.schema_migrations (filename, checksum, execution_ms, applied_by)
values
  ('202606070001_create_fitness_world_schema.sql', '25fe6191e223303f9103a3491a9525c4e14c3a4da866036d6e77e43543fb0df1', 0, current_user),
  ('202606080001_add_member_owner_isolation.sql', '26f6cab184208a3dec138bf5e08bae24a9997cce0f0ced2aff1566656767f0e1', 0, current_user),
  ('202606090002_add_member_fields.sql', '4a1b196d10768a1d37078c98d1851dfa217d47fc43f3f02126ff5dfc3084d8fc', 0, current_user),
  ('202606100001_add_payment_receipts.sql', '92081ad73af038ed144b57b3e76edb1290bedacb1f52090599d968a0d0b80e6f', 0, current_user),
  ('202606100002_add_renewal_history.sql', 'e97c8638f60de661922ee5af110179bc60774ff93f5c3be31ee54ff739307e70', 0, current_user),
  ('202606100003_add_whatsapp_sessions.sql', '484c390fa5d7a615767acd68b8f7146beb6e7ba3566c2bba5e88585e905dd889', 0, current_user),
  ('202606120002_add_deleted_status.sql', '9b3ca7b95ee6c283aacc62be8937f774058d2e59855892b4a999ca72b2b0111b', 0, current_user),
  ('202606130001_create_system_settings.sql', '0e132bd80f10e5b99f13e1814dd6a3881f3ff47907a0fd2c41d13c3811e573d8', 0, current_user),
  ('202612170001_atomic_membership_renewal.sql', '6826ddd8b6c2d478810a18a85e74306dd928507fd7a6956ead2ec6ac4f87a3b5', 0, current_user),
  ('202612170002_atomic_attendance_checkin.sql', '9ea452526b31d393a8bae59df70e690c81c462af2c7cfe73abf21d55cc9d75f6', 0, current_user),
  ('202612170003_payment_receipt_cycles.sql', 'e1ac2effcae3430f0f544374d8b3b255f3cd9bb8590e966c5348e65a6c070945', 0, current_user),
  ('202612180001_member_payment_lifecycle.sql', '401e3f3dd98effca9c9f6aa1418bc1c5e08ab3b0b10dc94e08b9bc2708b8bfe8', 0, current_user),
  ('202612190001_assign_orphan_member_owner.sql', 'a13623d446e3dd2504a4c77e3ee9e7fea01634dc5055b76590a14b04248b0b53', 0, current_user),
  ('202612200001_latest_attendance_for_dashboard.sql', '5761cff191cfe8d180f16279e2cb0c152f0ce3e125f7fb363cc8196d8e37e0e2', 0, current_user),
  ('202612210001_payment_receipt_summary.sql', '81766242844f3967735dca76b89941b14588012b64a6d22f266a1107bd1e84dd', 0, current_user),
  ('202612220001_dashboard_activity_ledger.sql', 'a9c0c970dafacb4be1a938b6ee30372038001e1cbbb84189691f9c4e36f04c3c', 0, current_user),
  ('202612230001_idempotent_payment_receipts.sql', 'e4c8801fa6b89b6f957aa62fb5c7e1a4db26d26aeec2d71d354384a8f52fb6b4', 0, current_user),
  ('202612240001_idempotent_membership_renewal.sql', 'f2b7bc28b699a0d6a60caaaa058b7f575c0e55a1fdd5770dd3948c450a467aae', 0, current_user),
  ('202612250001_gym_closures_and_two_month_plans.sql', 'd56b3637c5765cc4e56ab92a9c9e1f598addfdd01b42488570494de51fa22266', 0, current_user),
  ('202612260001_payment_idempotency_payload.sql', '85e11f8122d632db4e1b2601dc97a5cf200dbcac6835b2f634dff68cb6903271', 0, current_user),
  ('202612270001_require_rpc_owner_context.sql', '98356ede86f87b2ca372f33fd02adb98dcbd94c8141cff2c9170a05e79afc9de', 0, current_user),
  ('202612280001_reminder_delivery_outbox.sql', '5ad8e4db6128e422baa4a544f5f2fa200a4fbb191c00f594f74f618375ab2513', 0, current_user)
on conflict (filename) do nothing;

revoke all on function public.purge_member_data(uuid) from public, anon, authenticated;
grant execute on function public.purge_member_data(uuid) to service_role;
revoke all on function public.wipe_all_gym_data(uuid) from public, anon, authenticated;
grant execute on function public.wipe_all_gym_data(uuid) to service_role;;
