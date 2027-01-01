import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";

const trainer = "77777777-7777-4777-8777-777777777777";
const owner = "88888888-8888-4888-8888-888888888888";
const env = { SUPABASE_URL: "https://gymos.test", SUPABASE_ANON_KEY: "fixture", SUPABASE_SERVICE_ROLE_KEY: "fixture" };

test("a linked trainer can pause a gym reminder but cannot override the provider pause", async (t) => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  let writes = 0;
  let linked = true;
  globalThis.fetch = async (input, init) => {
    if (new URL(typeof input === "string" ? input : input.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof input === "string" ? input : input.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    switch (new URL(input).pathname) {
      case "/auth/v1/user": return Response.json({ id: trainer, email: "second@gym.test", app_metadata: { role: "trainer" } });
      case "/rest/v1/trainer_workspace_members": return Response.json(linked ? [{ user_id: trainer, workspace_owner_user_id: owner }] : []);
      case "/rest/v1/whatsapp_sessions": return Response.json([{ value: { whatsapp_enabled: "false" } }]);
      case "/rest/v1/gym_reminder_preferences": return Response.json([{ whatsapp_paused: true, sms_paused: false }]);
      case "/auth/v1/admin/users": return Response.json({ users: [
        { id: trainer, email: "second@gym.test", app_metadata: { role: "trainer" } },
        { id: owner, email: "owner@gym.test", app_metadata: { role: "trainer" } },
      ] });
      case "/rest/v1/rpc/set_gym_reminder_pause":
        writes += 1;
        assert.deepEqual(JSON.parse(init.body), { p_actor: trainer, p_owner: owner, p_channel: "whatsapp", p_paused: true });
        return Response.json({ whatsapp_paused: true });
      default: throw new Error("Unexpected request");
    }
  };
  const change = (paused) => worker.fetch(new Request("https://worker.test/api/trainer/workspace-settings", {
    method: "PUT", headers: { Authorization: "Bearer valid", "Content-Type": "application/json" },
    body: JSON.stringify({ channel: "whatsapp", paused, ownerId: "untrusted" }),
  }), env);
  const result = await change(true);
  assert.equal(result.status, 200);
  const { data } = await result.json();
  assert.deepEqual(data.trainerEmails, ["owner@gym.test", "second@gym.test"]);
  assert.deepEqual(data.channelSettings.whatsapp, { paused: true, providerReady: false });
  assert.equal((await change(false)).status, 409);
  linked = false;
  assert.equal((await change(true)).status, 403);
  assert.equal(writes, 1);
});

test("an unlinked trainer cannot retrieve the gym pairing QR or reset its session", async (t) => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  let protectedGatewayCalls = 0;
  globalThis.fetch = async (input) => {
    if (new URL(typeof input === "string" ? input : input.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof input === "string" ? input : input.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(input);
    switch (url.pathname) {
      case "/auth/v1/user": return Response.json({ id: trainer, email: "second@gym.test", app_metadata: { role: "trainer" } });
      case "/rest/v1/trainer_workspace_members": return Response.json([]);
      case "/rest/v1/whatsapp_sessions": return Response.json([{ value: {
        whatsapp_gateway_url: "https://gym-whatsapp.test", whatsapp_gateway_token: "private-token",
      } }]);
      case "/status": return Response.json({ status: "qr_ready", qrReady: true });
      case "/qr":
      case "/reset": protectedGatewayCalls += 1; return Response.json({ success: true, qrImage: "should-not-return" });
      default: throw new Error("Unexpected request");
    }
  };
  const options = { headers: { Authorization: "Bearer valid" } };
  const response = await worker.fetch(new Request("https://worker.test/api/whatsapp-gateway/status?includeQr=true", options), env);
  const { data } = await response.json();
  assert.equal(data.canManageGateway, false);
  assert.equal(data.qrImage, undefined);
  assert.equal(data.gatewayUrl, "");
  assert.equal((await worker.fetch(new Request("https://worker.test/api/whatsapp-gateway/reset", { ...options, method: "POST" }), env)).status, 403);
  assert.equal(protectedGatewayCalls, 0);
});


test("gateway QR readiness retries a short QR encoding race without disconnecting the session", async (t) => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  let qrCalls = 0;
  globalThis.fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    if (url.pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (url.pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{ owner_user_id: owner }]);
    switch (url.pathname) {
      case "/auth/v1/user": return Response.json({ id: owner, email: "owner@gym.test", app_metadata: { role: "developer" } });
      case "/rest/v1/trainer_workspace_members": return Response.json([]);
      case "/rest/v1/whatsapp_sessions": return Response.json([{ value: { whatsapp_gateway_url: "https://gym-whatsapp.test", whatsapp_gateway_token: "private-token" } }]);
      case "/status": return Response.json({ status: "qr_ready", qrReady: true });
      case "/qr":
        qrCalls += 1;
        return qrCalls < 3 ? Response.json({ success: false, error: "QR code is not ready" }, { status: 409 }) : Response.json({ success: true, qrImage: "data:image/png;base64,private" });
      default: throw new Error(`Unexpected request ${url.pathname}`);
    }
  };
  const response = await worker.fetch(new Request("https://worker.test/api/whatsapp-gateway/status?includeQr=true", { headers: { Authorization: "Bearer valid" } }), env);
  const { data } = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.status, "qr_ready");
  assert.equal(data.qrImage, "data:image/png;base64,private");
  assert.equal(qrCalls, 3);
});
