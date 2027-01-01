import fs from "node:fs";
import path from "node:path";
import { migrateAuthState, useMultiFileAuthState, useSqliteAuthState } from "@whiskeysockets/baileys";
import Database from "better-sqlite3";

const SQLITE_SIDECARS = ["", "-wal", "-shm"];

export async function openPersistentAuthState({ dbPath, legacyAuthDir, logger = console }) {
  if (typeof dbPath !== "string" || !dbPath.trim()) {
    throw new Error("AUTH_DB_PATH must be configured");
  }

  const resolvedDbPath = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(resolvedDbPath), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(resolvedDbPath), 0o700);

  const databaseAlreadyExisted = fs.existsSync(resolvedDbPath);
  let authState;
  try {
    authState = await useSqliteAuthState({ dbPath: resolvedDbPath });

    if (!databaseAlreadyExisted && hasLegacyAuthFiles(legacyAuthDir)) {
      const legacyState = await useMultiFileAuthState(path.resolve(legacyAuthDir));
      const result = await migrateAuthState({
        from: legacyState.state,
        to: authState.state,
        batchSize: 100,
        skipExisting: true,
        verify: true,
      });
      if (!result.verified || result.warnings.length > 0) {
        throw new Error("Legacy WhatsApp session migration did not verify");
      }
      await authState.saveCreds();
      logger.info?.({ event: "whatsapp_auth_migrated", keyTypes: Object.keys(result.counts).length }, "WhatsApp session moved to SQLite storage");
    }

    fs.chmodSync(resolvedDbPath, 0o600);
    return authState;
  } catch (error) {
    try {
      authState?.close();
    } catch {}
    if (!databaseAlreadyExisted) removeSqliteFiles(resolvedDbPath);
    throw error;
  }
}

export function clearPersistentAuthState({ authState, dbPath, legacyAuthDir }) {
  authState?.close();
  const resolvedDbPath = path.resolve(dbPath);
  if (fs.existsSync(resolvedDbPath)) {
    const db = new Database(resolvedDbPath, { fileMustExist: true, timeout: 5_000 });
    try {
      // Baileys 7.3.1 uses these two tables. The gateway delivery ledger can
      // share the file and must survive pairing resets.
      const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
      db.transaction(() => {
        if (tableExists.get("signal_keys")) db.exec("DELETE FROM signal_keys");
        if (tableExists.get("creds")) db.exec("DELETE FROM creds");
      }).immediate();
    } finally {
      db.close();
    }
  }
  if (legacyAuthDir) {
    const resolvedLegacyDir = path.resolve(legacyAuthDir);
    fs.mkdirSync(resolvedLegacyDir, { recursive: true, mode: 0o700 });
    for (const name of fs.readdirSync(resolvedLegacyDir)) {
      fs.rmSync(path.join(resolvedLegacyDir, name), { recursive: true, force: true });
    }
    fs.chmodSync(resolvedLegacyDir, 0o700);
  }
}

function hasLegacyAuthFiles(legacyAuthDir) {
  if (!legacyAuthDir) return false;
  try {
    return fs.readdirSync(path.resolve(legacyAuthDir)).some((name) => name.endsWith(".json"));
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function removeSqliteFiles(dbPath) {
  for (const suffix of SQLITE_SIDECARS) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}
