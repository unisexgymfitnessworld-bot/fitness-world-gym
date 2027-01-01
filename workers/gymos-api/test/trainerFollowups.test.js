import assert from "node:assert/strict";
import { test } from "node:test";
import Worker, { parseTrainerWhatsAppReply, runTrainerFollowups } from "../src/index.js";

const code = "ABCDEF0123456789";

test("only a strict trainer link code is accepted as a chat command", () => {
  assert.deepEqual(parseTrainerWhatsAppReply(`FW LINK ${code}`), { action: "link", code: code.toLowerCase() });
  for (const message of ["I paid", `FW PAID ${code} 250.50 UPI`, `FW DUE ${code}`, `FW LINK ${code} extra`]) {
    assert.equal(parseTrainerWhatsAppReply(message), null);
  }
});

test("scheduled trainer due lists are queued after 9 AM India time and then dispatched", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    calls.push({ path, body: init.body });
    if (path === "/rest/v1/whatsapp_sessions") return Response.json([{ value: {
      whatsapp_enabled: "true", whatsapp_provider: "self_hosted",
      whatsapp_gateway_url: "https://wa.test", whatsapp_gateway_token: "test-token",
    } }]);
    if (path === "/rest/v1/rpc/enqueue_trainer_whatsapp_followups") return Response.json(1);
    if (path === "/rest/v1/rpc/claim_trainer_whatsapp_followup_deliveries") return Response.json([]);
    throw new Error(`Unexpected request ${path}`);
  };
  const env = { SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "fixture" };
  await runTrainerFollowups(env, new Date("2027-01-01T03:20:00Z"));
  assert.equal(calls.filter(({ path }) => path.endsWith("/enqueue_trainer_whatsapp_followups")).length, 0);
  await runTrainerFollowups(env, new Date("2027-01-01T03:30:00Z"));
  assert.equal(calls.filter(({ path }) => path.endsWith("/enqueue_trainer_whatsapp_followups")).length, 1);
  assert.equal(calls.filter(({ path }) => path.endsWith("/claim_trainer_whatsapp_followup_deliveries")).length, 2);
});

test("the gateway webhook verifies a trainer link without recording a payment", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    assert.equal(new URL(url).pathname, "/rest/v1/rpc/apply_trainer_whatsapp_reply");
    const input = JSON.parse(init.body);
    assert.deepEqual({ action: input.p_action, code: input.p_code, amount: input.p_amount, receipt: input.p_receipt_no },
      { action: "link", code: code.toLowerCase(), amount: null, receipt: null });
    return Response.json("linked");
  };
  const token = "gateway-token-for-trainer-commands-123456";
  const response = await Worker.fetch(new Request("https://worker.test/api/internal/whatsapp/payment-claim", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ providerMessageId: "link-test-1", message: `FW LINK ${code}`, senderPhone: "919677910019", receivedAt: new Date().toISOString() }),
  }), { WHATSAPP_GATEWAY_TOKEN: token, SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "fixture",
    GYM_WORKSPACE_OWNER_USER_ID: "11111111-1111-4111-8111-111111111111" }, {});
  assert.equal(response.status, 202);
  assert.equal((await response.json()).data.accepted, true);
  assert.equal(calls, 1);
});

test("unauthorized or incomplete trainer webhook messages are rejected", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls += 1;
    assert.match(new URL(url).pathname, /whatsapp_payment_claims/);
    const input = JSON.parse(init.body);
    assert.equal(input.p_phone, "918940997955");
    return Response.json({ id: "claim" });
  };
  const token = "gateway-token-for-trainer-commands-123456";
  const env = { WHATSAPP_GATEWAY_TOKEN: token, SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "fixture" };
  const send = (message, auth = token) => Worker.fetch(new Request("https://worker.test/api/internal/whatsapp/payment-claim", {
    method: "POST", headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message, senderPhone: "918940997955", receivedAt: new Date().toISOString() }),
  }), env, {});
  assert.equal((await send(`FW PAID ${code} 100 CASH`, "wrong-token")).status, 401);
  const invalid = await (await send(`FW PAID ${code}`)).json();
  assert.equal(invalid.success, false);
  assert.equal(calls, 0);
  const ignored = await (await send(`FW PAID ${code} 100 CASH`)).json();
  assert.equal(ignored.success, false);
  assert.equal(calls, 0);
});

test("old trainer paid commands never enter payment claims or record a receipt", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => { throw new Error("No database call expected"); };
  const token = "gateway-token-for-trainer-commands-123456";
  const response = await Worker.fetch(new Request("https://worker.test/api/internal/whatsapp/payment-claim", {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ providerMessageId: "old-command-1", message: `FW PAID ${code} 100 CASH`, senderPhone: "919677910019", receivedAt: new Date().toISOString() }),
  }), { WHATSAPP_GATEWAY_TOKEN: token, SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "fixture",
    GYM_WORKSPACE_OWNER_USER_ID: "11111111-1111-4111-8111-111111111111" }, {});
  assert.equal(response.status, 202);
  assert.deepEqual((await response.json()).data, { accepted: false, reason: "trainer_payment_commands_disabled" });
});
