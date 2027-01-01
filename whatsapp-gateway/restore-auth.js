import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { decryptAuthBackup, parseBackupKey } from "./backup-codec.js";

process.umask(0o077);

const encryptedPath = process.argv[2];
if (!encryptedPath) throw new Error("Usage: node restore-auth.js /data/backups/whatsapp-auth-<timestamp>.sqlite.enc");

const dbPath = path.resolve(process.env.AUTH_DB_PATH ?? "/data/auth.sqlite");
const resolvedBackupPath = path.resolve(encryptedPath);
if (!fs.existsSync(resolvedBackupPath)) throw new Error("Encrypted auth backup does not exist");
if (fs.existsSync(dbPath) || fs.existsSync(`${dbPath}-wal`) || fs.existsSync(`${dbPath}-shm`)) {
  throw new Error("Refusing to overwrite existing auth data; move the current auth.sqlite and sidecar files aside first");
}

const key = parseBackupKey(process.env.AUTH_BACKUP_KEY);
const plaintext = decryptAuthBackup(fs.readFileSync(resolvedBackupPath), key);
fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
fs.chmodSync(path.dirname(dbPath), 0o700);

const temporaryPath = `${dbPath}.restore-${randomUUID()}.tmp`;
try {
  fs.writeFileSync(temporaryPath, plaintext, { mode: 0o600, flag: "wx" });
  const restoredDb = new Database(temporaryPath, { readonly: true, fileMustExist: true });
  try {
    const check = restoredDb.pragma("integrity_check");
    if (check.length !== 1 || check[0]?.integrity_check !== "ok") {
      throw new Error("Decrypted auth backup is not a healthy SQLite database");
    }
  } finally {
    restoredDb.close();
  }

  // linkSync is exclusive: it fails instead of replacing a DB created after the check above.
  fs.linkSync(temporaryPath, dbPath);
  fs.chmodSync(dbPath, 0o600);
} finally {
  fs.rmSync(temporaryPath, { force: true });
}
console.info(JSON.stringify({ event: "whatsapp_auth_backup_restored", file: path.basename(resolvedBackupPath) }));
