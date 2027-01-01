import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";

test("linked trainers store encrypted workspace SMSGate credentials without exposing them", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const trainer = "77777777-7777-4777-8777-777777777777";
  const owner = "88888888-8888-4888-8888-888888888888";
  let stored;
  let linked = true;
  let smsRequest;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/user") return Response.json({ id: trainer, email: "trainer@test.example", app_metadata: { role: "trainer" } });
    if (url.pathname === "/rest/v1/trainer_workspace_members") return Response.json(linked ? [{ user_id: trainer, workspace_owner_user_id: owner }] : []);
    if (url.pathname === "/rest/v1/gym_smsgate_settings") {
      if (init.method === "POST") {
        const body = JSON.parse(init.body);
        assert.equal(body.workspace_owner_user_id, owner);
        stored = body.encrypted_credentials;
        assert.ok(!stored.includes("private-password"));
        return new Response(null, { status: 201 });
      }
      assert.equal(url.searchParams.get("workspace_owner_user_id"), `eq.${owner}`);
      if (url.searchParams.get("select") === "encrypted_credentials") return Response.json(stored ? [{ encrypted_credentials: stored }] : []);
      return Response.json(stored ? [{ workspace_owner_user_id: owner }] : []);
    }
    if (url.pathname === "/rest/v1/whatsapp_sessions") return Response.json([{ value: { sms_enabled: "true", sms_provider: "smsgate" } }]);
    if (url.pathname === "/rest/v1/members") return Response.json([{ id: "99999999-9999-4999-8999-999999999999", owner_user_id: owner, name: "Asha", phone: "9876500001" }]);
    if (url.pathname === "/rest/v1/rpc/record_notification_message_event") return Response.json([]);
    if (url.hostname === "api.sms-gate.app" && url.pathname === "/3rdparty/v1/messages") {
      smsRequest = { authorization: new Headers(init.headers).get("Authorization"), body: JSON.parse(init.body) };
      return Response.json({ id: "sms-gate-message-1" }, { status: 201 });
    }
    throw new Error("Unexpected request");
  };
  const env = { SUPABASE_URL: "https://gymos.test", SUPABASE_ANON_KEY: "fixture", SUPABASE_SERVICE_ROLE_KEY: "fixture", RATE_LIMITER: { idFromName: x => x, get: () => ({ fetch: async () => Response.json({ allowed: true }) }) } };
  const request = () => worker.fetch(new Request("https://worker.test/api/trainer/smsgate", {
    method: "PUT", headers: { Authorization: "Bearer valid", "Content-Type": "application/json" },
    body: JSON.stringify({ username: "trainer", password: "private-password", deviceId: "device", owner: "untrusted" }),
  }), env);
  const response = await request();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { configured: true });
  assert.ok(stored);
  const sendResponse = await worker.fetch(new Request("https://worker.test/api/sms/send", {
    method: "POST", headers: { Authorization: "Bearer valid", "Content-Type": "application/json" },
    body: JSON.stringify({ memberId: "99999999-9999-4999-8999-999999999999", type: "sms", message: "Your membership is due soon." }),
  }), env);
  assert.equal(sendResponse.status, 200);
  const sent = await sendResponse.json();
  assert.equal(sent.data.results[0].status, "sent");
  assert.equal(sent.data.results[0].requestId, "sms-gate-message-1");
  assert.equal(smsRequest.body.deviceId, "device");
  assert.deepEqual(smsRequest.body.phoneNumbers, ["+919876500001"]);
  assert.equal(smsRequest.body.textMessage.text, "Your membership is due soon.");
  assert.equal(smsRequest.authorization, `Basic ${btoa("trainer:private-password")}`);
  assert.equal(JSON.stringify(sent).includes("private-password"), false);
  linked = false;
  assert.equal((await request()).status, 403);
});
