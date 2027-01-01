import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openDeliveryStore } from "../delivery-store.js";

test("incoming payment claims survive gateway restart and retry only when due", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "fitness-world-gateway-"));
  const dbPath = path.join(folder, "delivery.sqlite");
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const message = {
    providerMessageId: "919000000001:MESSAGE-1",
    senderPhone: "919000000001",
    message: "I paid by UPI",
    receivedAt: "2026-12-30T03:30:00.000Z",
  };

  let store = openDeliveryStore(dbPath);
  assert.equal(store.enqueueInbound(message.providerMessageId, message), true);
  assert.equal(store.enqueueInbound(message.providerMessageId, message), false);
  assert.equal(store.pendingInboundCount(), 1);
  store.close();

  store = openDeliveryStore(dbPath);
  const [pending] = store.listPendingInbound();
  assert.deepEqual(pending.payload, message);
  assert.equal(store.markInboundDelivered(message.providerMessageId), true);
  assert.equal(store.pendingInboundCount(), 0);
  store.close();
});
