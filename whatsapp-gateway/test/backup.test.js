import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { decryptAuthBackup, encryptAuthBackup, parseBackupKey } from "../backup-codec.js";

const KEY_HEX = "52".repeat(32);

test("auth backup encryption detects tampering and wrong keys", () => {
  const plaintext = Buffer.from("private WhatsApp session data");
  const key = parseBackupKey(KEY_HEX);
  const encrypted = encryptAuthBackup(plaintext, key);
  assert.deepEqual(decryptAuthBackup(encrypted, key), plaintext);
  assert.throws(() => decryptAuthBackup(encrypted, parseBackupKey("18".repeat(32))));

  const tampered = Buffer.from(encrypted);
  tampered[tampered.length - 1] ^= 0x01;
  assert.throws(() => decryptAuthBackup(tampered, key));
  assert.throws(() => parseBackupKey("too-short"), /64 hexadecimal/);
});

test("encrypted SQLite backups restore atomically and refuse to overwrite auth", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fitness-world-wa-backup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dbPath = path.join(root, "auth.sqlite");
  const backupDir = path.join(root, "backups");
  const restoredPath = path.join(root, "restored", "auth.sqlite");
  const gatewayDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const db = new Database(dbPath);
  db.exec("CREATE TABLE sessions (value TEXT NOT NULL); INSERT INTO sessions(value) VALUES ('persisted');");
  db.close();

  const env = {
    ...process.env,
    AUTH_DB_PATH: dbPath,
    AUTH_BACKUP_DIR: backupDir,
    AUTH_BACKUP_RETENTION: "2",
    AUTH_BACKUP_KEY: KEY_HEX,
  };
  const backup = spawnSync(process.execPath, ["backup-auth.js"], { cwd: gatewayDir, env, encoding: "utf8" });
  assert.equal(backup.status, 0, backup.stderr);
  const [backupName] = fs.readdirSync(backupDir).filter((name) => name.endsWith(".sqlite.enc"));
  assert.ok(backupName);
  assert.equal(fs.statSync(path.join(backupDir, backupName)).mode & 0o777, 0o600);

  const restore = spawnSync(process.execPath, ["restore-auth.js", path.join(backupDir, backupName)], {
    cwd: gatewayDir,
    env: { ...env, AUTH_DB_PATH: restoredPath },
    encoding: "utf8",
  });
  assert.equal(restore.status, 0, restore.stderr);
  const restored = new Database(restoredPath, { readonly: true, fileMustExist: true });
  assert.equal(restored.prepare("SELECT value FROM sessions").get().value, "persisted");
  assert.equal(restored.pragma("integrity_check")[0].integrity_check, "ok");
  restored.close();
  assert.equal(fs.statSync(restoredPath).mode & 0o777, 0o600);

  const refused = spawnSync(process.execPath, ["restore-auth.js", path.join(backupDir, backupName)], {
    cwd: gatewayDir,
    env: { ...env, AUTH_DB_PATH: restoredPath },
    encoding: "utf8",
  });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Refusing to overwrite existing auth data/);
});
