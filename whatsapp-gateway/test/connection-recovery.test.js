import assert from "node:assert/strict";
import test from "node:test";
import { DisconnectReason } from "@whiskeysockets/baileys";
import { connectionRecovery } from "../connection-recovery.js";

test("temporary WhatsApp failures keep auth and retry with backoff", () => {
  assert.equal(connectionRecovery(DisconnectReason.badSession), "retry");
  assert.equal(connectionRecovery(DisconnectReason.unavailableService), "retry");
  assert.equal(connectionRecovery(DisconnectReason.timedOut), "retry");
  assert.equal(connectionRecovery(undefined), "retry");
});

test("WhatsApp logout requires pairing and the post-pairing close requests a restart", () => {
  assert.equal(connectionRecovery(DisconnectReason.loggedOut), "pair");
  assert.equal(connectionRecovery(DisconnectReason.restartRequired), "restart");
});

test("replaced or refused WhatsApp connections pause and preserve local auth", () => {
  assert.equal(connectionRecovery(DisconnectReason.connectionReplaced), "pause");
  assert.equal(connectionRecovery(DisconnectReason.forbidden), "pause");
  assert.equal(connectionRecovery(DisconnectReason.multideviceMismatch), "pause");
});
