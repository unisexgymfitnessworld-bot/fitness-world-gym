import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareIncomingPaymentClaim, dispatchInboundClaims } from "../inbound-claims.js";
import { openDeliveryStore } from "../delivery-store.js";

const NOW = new Date("2026-12-30T18:30:00.000Z");
const envelope = (overrides = {}) => ({
  key: { remoteJid: "918940997955@s.whatsapp.net", id: "CLAIM-1" },
  message: { conversation: "I paid — FW TEST 7462" },
  messageTimestamp: 1798655400,
  ...overrides,
});

function fixture(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "fw-inbound-test-"));
  const dbPath = path.join(folder, "claims.sqlite");
  let store = openDeliveryStore(dbPath);
  t.after(() => { store.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  return {
    get store() { return store; },
    reopen() { store.close(); store = openDeliveryStore(dbPath); },
  };
}

test("inbound captions and wrapped replies are recognized; unrelated, self and group messages are excluded", () => {
  for (const message of [
    { extendedTextMessage: { text: "Payment done" } },
    { ephemeralMessage: { message: { imageMessage: { caption: "பணம் செலுத்தினேன்" } } } },
    { documentWithCaptionMessage: { message: { documentMessage: { caption: "UPI sent" } } } },
  ]) assert.ok(prepareIncomingPaymentClaim(envelope({ message }), NOW));
  for (const input of [
    { message: { conversation: "Hello, gym timings?" } },
    { key: { remoteJid: "918940997955@s.whatsapp.net", id: "C", fromMe: true } },
    { key: { remoteJid: "123456789@g.us", id: "C", remoteJidAlt: "918940997955@s.whatsapp.net" } },
    { key: { remoteJid: "status@broadcast", id: "C" } },
    { key: { remoteJid: "918940997955@s.whatsapp.net" } },
    { message: { conversation: "I paid " + "x".repeat(800) } },
  ]) assert.equal(prepareIncomingPaymentClaim(envelope(input), NOW), null);
});

test("invalid provider timestamps use a valid receipt time instead of losing the reply", () => {
  for (const messageTimestamp of [undefined, 0, NaN, Infinity, 1e30]) {
    assert.equal(prepareIncomingPaymentClaim(envelope({ messageTimestamp }), NOW).receivedAt, NOW.toISOString());
  }
});

test("an unresolved LID claim survives restart and is delivered after its phone mapping arrives", async (t) => {
  const f = fixture(t);
  const queued = prepareIncomingPaymentClaim(envelope({ key: { remoteJid: "123456789012345@lid", id: "CLAIM-1" } }), NOW);
  assert.equal(f.store.enqueueInbound(queued.providerMessageId, queued), true);
  const requests = [];
  const options = {
    webhookUrl: "https://worker.test/claim", token: "test-only",
    fetchImpl: async (_url, init) => { requests.push(JSON.parse(init.body)); return Response.json({ accepted: true }); },
  };
  await dispatchInboundClaims({ ...options, store: f.store });
  assert.equal(requests.length, 0);
  assert.equal(f.store.pendingInboundCount(), 1);
  assert.equal(f.store.listPendingInbound().length, 0, "mapping retries respect backoff");
  f.reopen();
  assert.equal(f.store.pendingInboundCount(), 1);
  assert.equal(f.store.wakeUnresolvedInbound(), 1);
  await dispatchInboundClaims({ ...options, store: f.store, lidMapping: { async getPNForLID() { return "918940997955@s.whatsapp.net"; } } });
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0], {
    providerMessageId: "918940997955@s.whatsapp.net:CLAIM-1",
    senderPhone: "918940997955", message: queued.message, receivedAt: queued.receivedAt,
  });
  assert.equal(f.store.pendingInboundCount(), 0);
  assert.equal(f.store.enqueueInbound(queued.providerMessageId, queued), false);
});

test("network failures and webhook rejection preserve the inbound queue with retry backoff", async (t) => {
  const f = fixture(t);
  for (const [id, fetchImpl] of [
    ["NETWORK", async () => { throw new TypeError("network unavailable"); }],
    ["AUTH", async () => new Response(null, { status: 401 })],
    ["DATABASE", async () => new Response(null, { status: 503 })],
  ]) {
    const queued = prepareIncomingPaymentClaim(envelope({ key: { remoteJid: "918940997955@s.whatsapp.net", id } }), NOW);
    f.store.enqueueInbound(queued.providerMessageId, queued);
    await dispatchInboundClaims({ store: f.store, webhookUrl: "https://worker.test/claim", token: "test", fetchImpl });
  }
  assert.equal(f.store.pendingInboundCount(), 3);
  assert.equal(f.store.listPendingInbound().length, 0);
  f.reopen();
  assert.equal(f.store.pendingInboundCount(), 3);
  assert.equal(f.store.wakeUnresolvedInbound(), 0, "mapping events do not bypass provider backoff");
});

test("legacy queue records are retried without changing their provider deduplication key", async (t) => {
  const f = fixture(t);
  const original = { providerMessageId: "918940997955:OLD-KEY", senderPhone: "918940997955", message: "I paid", receivedAt: NOW.toISOString() };
  f.store.enqueueInbound(original.providerMessageId, original);
  await dispatchInboundClaims({
    store: f.store, webhookUrl: "https://worker.test/claim", token: "test",
    fetchImpl: async (_url, init) => { assert.deepEqual(JSON.parse(init.body), original); return Response.json({ duplicate: true }); },
  });
  assert.equal(f.store.pendingInboundCount(), 0);
});

test("shutdown during sender lookup leaves the claim queued for the next process", async (t) => {
  const f = fixture(t);
  const queued = prepareIncomingPaymentClaim(envelope({ key: { remoteJid: "123456789012345@lid", id: "C" } }), NOW);
  f.store.enqueueInbound(queued.providerMessageId, queued);
  let current = true;
  await dispatchInboundClaims({
    store: f.store, webhookUrl: "https://worker.test/claim", token: "test", isCurrent: () => current,
    lidMapping: { async getPNForLID() { current = false; return "918940997955@s.whatsapp.net"; } },
    fetchImpl: async () => { throw new Error("Must not contact the webhook after shutdown"); },
  });
  assert.equal(f.store.pendingInboundCount(), 1);
  assert.equal(f.store.listPendingInbound()[0].attemptCount, 0);
});
