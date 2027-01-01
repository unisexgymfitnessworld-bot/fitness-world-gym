import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { useMultiFileAuthState } from "@whiskeysockets/baileys";
import { clearPersistentAuthState, openPersistentAuthState } from "../auth-state.js";
import { openDeliveryStore } from "../delivery-store.js";

function makePaths() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fitness-world-wa-"));
  return {
    root,
    dbPath: path.join(root, "private", "auth.sqlite"),
    legacyAuthDir: path.join(root, "legacy-auth"),
  };
}

test("SQLite auth state persists credentials and signal keys across reopen", async (t) => {
  const paths = makePaths();
  t.after(() => fs.rmSync(paths.root, { recursive: true, force: true }));

  const first = await openPersistentAuthState(paths);
  await first.state.keys.set({ session: { "session-id": { marker: "persisted" } } });
  await first.saveCreds();
  first.close();

  const second = await openPersistentAuthState(paths);
  const stored = await second.state.keys.get("session", ["session-id"]);
  assert.deepEqual(stored["session-id"], { marker: "persisted" });
  second.close();

  assert.equal(fs.statSync(paths.dbPath).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(paths.dbPath)).mode & 0o777, 0o700);
});

test("legacy multi-file auth is migrated and verified without deleting its source", async (t) => {
  const paths = makePaths();
  t.after(() => fs.rmSync(paths.root, { recursive: true, force: true }));
  fs.mkdirSync(paths.legacyAuthDir, { recursive: true });

  const legacy = await useMultiFileAuthState(paths.legacyAuthDir);
  await legacy.state.keys.set({ session: { "legacy-id": { marker: "copied" } } });
  await legacy.saveCreds();

  const migrated = await openPersistentAuthState(paths);
  const stored = await migrated.state.keys.get("session", ["legacy-id"]);
  assert.deepEqual(stored["legacy-id"], { marker: "copied" });
  assert.equal(fs.readdirSync(paths.legacyAuthDir).some((name) => name.endsWith(".json")), true);
  migrated.close();
});

test("pairing reset clears auth and preserves pending claims and sent reminders", async (t) => {
  const paths = makePaths();
  t.after(() => fs.rmSync(paths.root, { recursive: true, force: true }));
  fs.mkdirSync(paths.legacyAuthDir, { recursive: true });
  fs.writeFileSync(path.join(paths.legacyAuthDir, "creds.json"), "{}");

  const authState = await openPersistentAuthState(paths);
  authState.state.creds.registered = true;
  await authState.saveCreds();
  await authState.state.keys.set({ session: { "old-session": { marker: "clear me" } } });
  const delivery = openDeliveryStore(paths.dbPath);
  t.after(() => delivery.close());
  const payload = { providerMessageId: "claim-before-reset", message: "I paid" };
  assert.equal(delivery.enqueueInbound(payload.providerMessageId, payload), true);
  const beginReminder = () => delivery.begin("reminder-before-reset", "919000000001@s.whatsapp.net", "Membership reminder");
  assert.deepEqual(beginReminder(), { state: "acquired" });
  assert.equal(delivery.markSent("reminder-before-reset", "sent-before-reset"), true);

  clearPersistentAuthState({ ...paths, authState });
  assert.deepEqual(fs.readdirSync(paths.legacyAuthDir), []);
  assert.deepEqual(delivery.listPendingInbound()[0].payload, payload);
  assert.deepEqual(beginReminder(), { state: "sent", messageId: "sent-before-reset" });

  const freshAuth = await openPersistentAuthState(paths);
  try {
    assert.equal(freshAuth.state.creds.registered, false);
    assert.deepEqual(await freshAuth.state.keys.get("session", ["old-session"]), {});
  } finally {
    freshAuth.close();
  }
});
