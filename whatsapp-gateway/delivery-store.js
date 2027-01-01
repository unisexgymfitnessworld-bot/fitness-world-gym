import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export function openDeliveryStore(dbPath) {
  if (typeof dbPath !== "string" || !dbPath.trim()) {
    throw new Error("DELIVERY_DB_PATH must be configured");
  }

  const resolvedPath = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(resolvedPath), 0o700);
  const db = new Database(resolvedPath);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = FULL");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    create table if not exists gateway_deliveries (
      idempotency_key text primary key,
      payload_hash text not null,
      status text not null check (status in ('sending', 'sent', 'unknown')),
      provider_message_id text,
      created_at integer not null,
      updated_at integer not null
    );
    create index if not exists idx_gateway_deliveries_created
      on gateway_deliveries (created_at);
    create table if not exists gateway_inbound_claims (
      provider_message_id text primary key,
      payload_json text not null,
      status text not null check (status in ('pending', 'delivered')),
      attempt_count integer not null default 0,
      next_attempt_at integer not null,
      last_error_code text,
      created_at integer not null,
      updated_at integer not null
    );
    create index if not exists idx_gateway_inbound_claims_retry
      on gateway_inbound_claims (next_attempt_at, created_at)
      where status = 'pending';
  `);
  db.prepare("update gateway_deliveries set status = 'unknown', updated_at = ? where status = 'sending'")
    .run(Date.now());
  db.prepare("delete from gateway_deliveries where status in ('sent', 'unknown') and created_at < ?")
    .run(Date.now() - RETENTION_MS);
  db.prepare("delete from gateway_inbound_claims where status = 'delivered' and created_at < ?")
    .run(Date.now() - RETENTION_MS);
  fs.chmodSync(resolvedPath, 0o600);

  const find = db.prepare("select * from gateway_deliveries where idempotency_key = ?");
  const insert = db.prepare(`
    insert into gateway_deliveries (idempotency_key, payload_hash, status, created_at, updated_at)
    values (?, ?, 'sending', ?, ?)
  `);
  const beginTransaction = db.transaction((idempotencyKey, payloadHash, now) => {
    const existing = find.get(idempotencyKey);
    if (existing) {
      if (existing.payload_hash !== payloadHash) return { state: "conflict" };
      if (existing.status === "sent") {
        return { state: "sent", messageId: existing.provider_message_id ?? null };
      }
      return { state: existing.status };
    }
    insert.run(idempotencyKey, payloadHash, now, now);
    return { state: "acquired" };
  });

  return {
    begin(idempotencyKey, jid, message) {
      const payloadHash = crypto.createHash("sha256").update(`${jid}\n${message}`).digest("hex");
      return beginTransaction(idempotencyKey, payloadHash, Date.now());
    },
    markSent(idempotencyKey, messageId) {
      return db.prepare(`
        update gateway_deliveries
        set status = 'sent', provider_message_id = ?, updated_at = ?
        where idempotency_key = ? and status = 'sending'
      `).run(messageId, Date.now(), idempotencyKey).changes === 1;
    },
    markUnknown(idempotencyKey) {
      return db.prepare(`
        update gateway_deliveries set status = 'unknown', updated_at = ?
        where idempotency_key = ? and status = 'sending'
      `).run(Date.now(), idempotencyKey).changes === 1;
    },
    enqueueInbound(providerMessageId, payload) {
      const now = Date.now();
      return db.prepare(`
        insert into gateway_inbound_claims
          (provider_message_id, payload_json, status, attempt_count, next_attempt_at, created_at, updated_at)
        values (?, ?, 'pending', 0, ?, ?, ?)
        on conflict (provider_message_id) do nothing
      `).run(providerMessageId, JSON.stringify(payload), now, now, now).changes === 1;
    },
    listPendingInbound(limit = 20) {
      const rows = db.prepare(`
        select provider_message_id, payload_json, attempt_count
        from gateway_inbound_claims
        where status = 'pending' and next_attempt_at <= ?
        order by created_at asc
        limit ?
      `).all(Date.now(), Math.max(1, Math.min(100, limit)));
      return rows.map((row) => ({
        providerMessageId: row.provider_message_id,
        payload: JSON.parse(row.payload_json),
        attemptCount: row.attempt_count,
      }));
    },
    markInboundDelivered(providerMessageId) {
      return db.prepare(`
        update gateway_inbound_claims
        set status = 'delivered', attempt_count = attempt_count + 1, last_error_code = null, updated_at = ?
        where provider_message_id = ? and status = 'pending'
      `).run(Date.now(), providerMessageId).changes === 1;
    },
    markInboundFailed(providerMessageId, errorCode) {
      const row = db.prepare("select attempt_count from gateway_inbound_claims where provider_message_id = ?").get(providerMessageId);
      if (!row) return false;
      const attemptCount = row.attempt_count + 1;
      const delayMs = Math.min(6 * 60 * 60 * 1_000, 5 * 60 * 1_000 * (2 ** Math.min(attemptCount - 1, 6)));
      return db.prepare(`
        update gateway_inbound_claims
        set attempt_count = ?, next_attempt_at = ?, last_error_code = ?, updated_at = ?
        where provider_message_id = ? and status = 'pending'
      `).run(attemptCount, Date.now() + delayMs, errorCode, Date.now(), providerMessageId).changes === 1;
    },
    pendingInboundCount() {
      return db.prepare("select count(*) as count from gateway_inbound_claims where status = 'pending'").get().count;
    },
    wakeUnresolvedInbound() {
      return db.prepare(`
        update gateway_inbound_claims set next_attempt_at = ?
        where status = 'pending' and last_error_code = 'SENDER_MAPPING_PENDING'
      `).run(Date.now()).changes;
    },
    close() {
      db.close();
    },
  };
}
