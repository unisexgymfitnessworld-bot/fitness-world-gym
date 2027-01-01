import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { constantTimeTokenMatches, createGatewayApp, parseSendPayload } from "../gateway-app.js";
import { openDeliveryStore } from "../delivery-store.js";
import { renderReceiptPdf } from "../receipt-pdf.js";

const TOKEN = "a".repeat(64);

async function listenForTest(t, overrides = {}) {
  const state = { status: "connecting", qrReady: false };
  const calls = { send: [], reset: 0 };
  const app = createGatewayApp({
    token: TOKEN,
    snapshot: () => state,
    getQr: () => "test-pairing-data",
    sendMessage: async (jid, message) => {
      calls.send.push({ jid, message });
      return { key: { id: "message-123" } };
    },
    resetSession: async () => { calls.reset += 1; },
    logger: { error() {} },
    ...overrides,
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  }));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    state,
    calls,
  };
}

test("gateway tokens require a strong configured secret and compare safely", () => {
  assert.equal(constantTimeTokenMatches("short", "short"), false);
  assert.equal(constantTimeTokenMatches(TOKEN, TOKEN), true);
  assert.equal(constantTimeTokenMatches(`${TOKEN}x`, TOKEN), false);
  assert.equal(constantTimeTokenMatches(undefined, TOKEN), false);
});

test("send payload accepts a valid E.164-style phone and trims the message", () => {
  assert.deepEqual(parseSendPayload({ to: "+91 98765-43210", message: "  Renewal due  " }), {
    jid: "919876543210@s.whatsapp.net",
    message: "Renewal due",
  });
  assert.match(parseSendPayload({ to: "123", message: "hello" }).error, /10 to 15 digits/);
  assert.match(parseSendPayload({ to: "919876543210", message: "  " }).error, /1 to 4096/);
  assert.match(parseSendPayload({ to: "919876543210", message: "x".repeat(4097) }).error, /1 to 4096/);
  assert.match(parseSendPayload(null).error, /Request body/);
});

test("PDF receipts are authenticated, generated once, and materially different retries are rejected", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gymos-pdf-receipt-"));
  const store = openDeliveryStore(path.join(directory, "delivery.db"));
  t.after(() => { store.close(); fs.rmSync(directory, { recursive: true }); });
  const sends = [];
  const receipt = { receiptNo: "FW-R-123", memberCode: "FW-901", amount: "250.00", paidOn: "2026-12-31", method: "UPI" };
  const { base, state } = await listenForTest(t, { deliveryStore: store, sendMessage: async (jid, message, details) => {
    const pdf = await renderReceiptPdf(details);
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.ok(pdf.length < 16 * 1024, `Receipt PDF should stay under 16 KiB; got ${pdf.length}`);
    sends.push({ jid, message, details });
    return { key: { id: "receipt-doc-123" } };
  } });
  state.status = "connected";
  const payload = { to: "918940997955", message: "Thank you. Your receipt is attached.",
    idempotencyKey: "5a67c56c-5447-4db1-b3a0-945192622811", receipt };
  const send = (body, authenticated = true) => fetch(`${base}/send-receipt`, {
    method: "POST", headers: { "Content-Type": "application/json", ...(authenticated ? { Authorization: `Bearer ${TOKEN}` } : {}) },
    body: JSON.stringify(body),
  });
  assert.equal((await send(payload, false)).status, 401);
  assert.equal((await send({ ...payload, receipt: undefined })).status, 400);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.deepEqual(await (await send(payload)).json(), { success: true, messageId: "receipt-doc-123" });
  }
  assert.equal((await send({ ...payload, receipt: { ...receipt, amount: "251.00" } })).status, 409);
  assert.deepEqual(sends, [{ jid: "918940997955@s.whatsapp.net", message: payload.message, details: receipt }]);
});

test("health and readiness are public; detailed status requires a token", async (t) => {
  const { base } = await listenForTest(t);
  const health = await fetch(`${base}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { success: true, status: "ok" });

  const ready = await fetch(`${base}/readyz`);
  assert.equal(ready.status, 503);
  assert.deepEqual(await ready.json(), { success: false, status: "connecting" });

  assert.equal((await fetch(`${base}/status`)).status, 401);
  const status = await fetch(`${base}/status`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(status.status, 200);
  assert.deepEqual(await status.json(), { success: true, status: "connecting", qrReady: false, pendingInboundClaims: 0,
    uptimeSeconds: null, memoryRssMb: null, diskTotalMb: null, diskFreeMb: null });
  assert.equal(status.headers.get("cache-control").includes("no-store"), true);
});

test("gateway status reports bounded process and storage metrics", async (t) => {
  const { base } = await listenForTest(t, { snapshot: () => ({ status: "connected", qrReady: false,
    uptimeSeconds: 125, memoryRssMb: 94, diskTotalMb: 15000, diskFreeMb: 14000 }) });
  const status = await (await fetch(`${base}/status`, { headers: { Authorization: `Bearer ${TOKEN}` } })).json();
  assert.equal(status.uptimeSeconds, 125);
  assert.equal(status.memoryRssMb, 94);
  assert.equal(status.diskFreeMb, 14000);
  assert.equal(status.status, "connected");
});

test("QR, send and reset require the bearer token", async (t) => {
  const { base, calls } = await listenForTest(t);
  for (const [path, method] of [["/qr", "GET"], ["/send", "POST"], ["/reset", "POST"]]) {
    const response = await fetch(`${base}${path}`, { method });
    assert.equal(response.status, 401, `${method} ${path} should reject missing auth`);
  }
  assert.equal(calls.reset, 0);
  assert.equal(calls.send.length, 0);
});

test("QR is private, uncached and only returned when available", async (t) => {
  const state = { status: "qr_ready", qrReady: true };
  const { base } = await listenForTest(t, { snapshot: () => state });
  const response = await fetch(`${base}/qr`, { headers: { Authorization: `Bearer ${TOKEN}` } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control").includes("no-store"), true);
  assert.match((await response.json()).qrImage, /^data:image\/png;base64,/);
});

test("send rejects disconnected and malformed requests, then delivers when connected", async (t) => {
  const { base, state, calls } = await listenForTest(t);
  const auth = { Authorization: `Bearer ${TOKEN}` };

  const disconnected = await fetch(`${base}/send`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ to: "919876543210", message: "Renewal due" }),
  });
  assert.equal(disconnected.status, 503);
  assert.equal(calls.send.length, 0);

  const invalid = await fetch(`${base}/send`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ to: "bad", message: "Renewal due" }),
  });
  assert.equal(invalid.status, 400);

  const malformed = await fetch(`${base}/send`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: "{bad-json",
  });
  assert.equal(malformed.status, 400);

  state.status = "connected";
  const sent = await fetch(`${base}/send`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ to: "919876543210", message: "  Renewal due  " }),
  });
  assert.equal(sent.status, 200);
  assert.deepEqual(await sent.json(), { success: true, messageId: "message-123" });
  assert.deepEqual(calls.send, [{ jid: "919876543210@s.whatsapp.net", message: "Renewal due" }]);
});

test("reset clears the session through the authenticated handler", async (t) => {
  const { base, calls } = await listenForTest(t);
  const response = await fetch(`${base}/reset`, {
    method: "POST",
    headers: { Authorization: `Bearer ${TOKEN}` },
  });
  assert.equal(response.status, 200);
  assert.equal(calls.reset, 1);
});

test("concurrent reminder requests and a restart keep one provider send and its original result", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "fw-send-test-"));
  const dbPath = path.join(folder, "ledger.sqlite");
  let store = openDeliveryStore(dbPath);
  t.after(() => { store.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  let started;
  let finish;
  const sending = new Promise((resolve) => { started = resolve; });
  const release = new Promise((resolve) => { finish = resolve; });
  let providerCalls = 0;
  const { base, state } = await listenForTest(t, {
    deliveryStore: () => store,
    sendMessage: async () => { providerCalls += 1; started(); await release; return { key: { id: "ORIGINAL-MESSAGE" } }; },
  });
  state.status = "connected";
  const input = { to: "918940997955", message: "Test reminder", idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
  const send = (body = input) => fetch(`${base}/send`, {
    method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const first = send();
  await sending;
  const overlap = await send();
  assert.equal(overlap.status, 503);
  assert.equal((await overlap.json()).code, "WHATSAPP_DELIVERY_PENDING");
  finish();
  assert.equal((await (await first).json()).messageId, "ORIGINAL-MESSAGE");
  store.close();
  store = openDeliveryStore(dbPath);
  const replay = await send();
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).messageId, "ORIGINAL-MESSAGE");
  const conflict = await send({ ...input, message: "Different payment" });
  assert.equal(conflict.status, 409);
  assert.equal(providerCalls, 1);
});

test("an uncertain provider result stays visible and never triggers an automatic duplicate", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "fw-unknown-test-"));
  let store = openDeliveryStore(path.join(folder, "ledger.sqlite"));
  t.after(() => { store.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  let providerCalls = 0;
  const { base, state } = await listenForTest(t, {
    deliveryStore: () => store,
    sendMessage: async () => { providerCalls += 1; throw new Error("Connection lost after handing off"); },
  });
  state.status = "connected";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await fetch(`${base}/send`, {
      method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ to: "918940997955", message: "Test receipt", idempotencyKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }),
    });
    assert.equal(response.status, 503);
    const result = await response.json();
    assert.equal(result.code, "WHATSAPP_DELIVERY_RESULT_UNKNOWN");
    assert.equal(result.retryable, false);
    if (attempt === 0) {
      store.close();
      store = openDeliveryStore(path.join(folder, "ledger.sqlite"));
    }
  }
  assert.equal(providerCalls, 1);
});
