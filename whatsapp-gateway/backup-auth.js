import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import Database from "better-sqlite3";
import { encryptAuthBackup, parseBackupKey } from "./backup-codec.js";

process.umask(0o077);

const dbPath = path.resolve(process.env.AUTH_DB_PATH ?? "/data/auth.sqlite");
const backupDir = path.resolve(process.env.AUTH_BACKUP_DIR ?? "/data/backups");
const retentionCount = Number.parseInt(process.env.AUTH_BACKUP_RETENTION ?? "7", 10);

if (!Number.isInteger(retentionCount) || retentionCount < 1 || retentionCount > 100) {
  throw new Error("AUTH_BACKUP_RETENTION must be between 1 and 100");
}
const key = parseBackupKey(process.env.AUTH_BACKUP_KEY);
fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
fs.chmodSync(backupDir, 0o700);

const timestamp = new Date().toISOString().replace(/[-:.]/g, "");
const suffix = randomBytes(3).toString("hex");
const temporaryPath = path.join(backupDir, `.auth-${timestamp}-${suffix}.sqlite.tmp`);
const encryptedTemporaryPath = path.join(backupDir, `.auth-${timestamp}-${suffix}.enc.tmp`);
const destinationPath = path.join(backupDir, `whatsapp-auth-${timestamp}-${suffix}.sqlite.enc`);
let db;

try {
  db = new Database(dbPath, { readonly: true, fileMustExist: true });
  await db.backup(temporaryPath);
  const encrypted = encryptAuthBackup(fs.readFileSync(temporaryPath), key);
  fs.writeFileSync(encryptedTemporaryPath, encrypted, { mode: 0o600, flag: "wx" });
  fs.renameSync(encryptedTemporaryPath, destinationPath);
} finally {
  db?.close();
  fs.rmSync(temporaryPath, { force: true });
  fs.rmSync(encryptedTemporaryPath, { force: true });
}

const backups = fs.readdirSync(backupDir)
  .filter((name) => /^whatsapp-auth-\d{8}T\d{9}Z-[a-f0-9]{6}\.sqlite\.enc$/.test(name))
  .sort()
  .reverse();
for (const oldName of backups.slice(retentionCount)) {
  fs.rmSync(path.join(backupDir, oldName), { force: true });
}

console.info(JSON.stringify({ event: "whatsapp_auth_backup_created", file: path.basename(destinationPath) }));
