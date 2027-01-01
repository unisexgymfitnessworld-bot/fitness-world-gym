import assert from "node:assert/strict";
import { test } from "node:test";
import Worker, { isPaymentClaimMessage } from "../src/index.js";

const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const GATEWAY_TOKEN = "gateway-test-secret-that-is-longer-than-32-characters";

test("incoming WhatsApp claim phrase detection handles English and Tamil without matching ordinary chat", () => {
  assert.equal(isPaymentClaimMessage("I paid 500 by UPI"), true);
  assert.equal(isPaymentClaimMessage("Payment sent, please check"), true);
  assert.equal(isPaymentClaimMessage("பணம் கட்டினேன்"), true);
  assert.equal(isPaymentClaimMessage("Can I come at 6 PM?"), false);
});


test("private gateway webhook stores an idempotent payment claim without trainer auth", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (request, init = {}) => {
    const url = new URL(typeof request === "string" ? request : request.url);
    calls.push({ url, init });
    if (url.pathname === "/rest/v1/rpc/receive_whatsapp_payment_claim") {
      return Response.json({ duplicate: false });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  const env = {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
    WHATSAPP_GATEWAY_TOKEN: GATEWAY_TOKEN,
    GYM_WORKSPACE_OWNER_USER_ID: OWNER_ID,
  };
  const response = await Worker.fetch(new Request("https://gymos.test/api/internal/whatsapp/payment-claim", {
    method: "POST",
    headers: { Authorization: `Bearer ${GATEWAY_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      providerMessageId: "919000000001:ABCD",
      senderPhone: "919000000001",
      message: "I paid 500 by UPI",
      receivedAt: "2026-12-30T03:30:00.000Z",
    }),
  }), env);
  assert.equal(response.status, 202);
  assert.deepEqual((await response.json()).data, { accepted: true, duplicate: false });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    p_workspace_owner_user_id: OWNER_ID,
    p_provider_message_id: "919000000001:ABCD",
    p_sender_phone: "919000000001",
    p_message_excerpt: "I paid 500 by UPI",
    p_received_at: "2026-12-30T03:30:00.000Z",
  });
});

test("private gateway webhook rejects a bad token before contacting Supabase", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error("Unexpected fetch"); };
  const response = await Worker.fetch(new Request("https://gymos.test/api/internal/whatsapp/payment-claim", {
    method: "POST",
    headers: { Authorization: "Bearer wrong-token", "Content-Type": "application/json" },
    body: JSON.stringify({}),
  }), { WHATSAPP_GATEWAY_TOKEN: GATEWAY_TOKEN });
  assert.equal(response.status, 401);
  assert.equal(called, false);
});

test("private gateway webhook bounds its streamed request body", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let called = false;
  globalThis.fetch = async () => { called = true; throw new Error("Unexpected fetch"); };
  const response = await Worker.fetch(new Request("https://gymos.test/api/internal/whatsapp/payment-claim", {
    method: "POST",
    headers: { Authorization: `Bearer ${GATEWAY_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ message: "x".repeat(5_000) }),
  }), { WHATSAPP_GATEWAY_TOKEN: GATEWAY_TOKEN });
  assert.equal(response.status, 413);
  assert.equal(called, false);
});

test("trainer can list, approve, and reject scoped payment claims through the API", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (request, init = {}) => {
    const url = new URL(typeof request === "string" ? request : request.url);
    const method = init.method ?? "GET";
    calls.push({ pathname: url.pathname, body: init.body ? JSON.parse(init.body) : null });
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: "22222222-2222-4222-8222-222222222222", email: "trainer@example.test", app_metadata: { role: "trainer" } });
    }
    if (url.pathname === "/rest/v1/trainer_workspace_members") {
      return Response.json([{ workspace_owner_user_id: OWNER_ID }]);
    }
    if (url.pathname === "/rest/v1/rpc/list_whatsapp_payment_claims") {
      return Response.json([{ id: "33333333-3333-4333-8333-333333333333", sender_phone: "919000000001", match_status: "matched", received_at: "2026-12-30T03:30:00Z", status: "pending", member_id: "44444444-4444-4444-8444-444444444444", member_name: "Maya", member_reg_no: "FW-1", member_balance: 700 }]);
    }
    if (url.pathname === "/rest/v1/rpc/review_whatsapp_payment_claim") {
      return Response.json({ claim: { status: init.body ? JSON.parse(init.body).p_action === "approve" ? "approved" : "rejected" : "pending" } });
    }
    throw new Error(`Unexpected request: ${url.pathname}`);
  };
  const env = {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_ANON_KEY: "unit-test-anon",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
  };
  const auth = { Authorization: "Bearer trainer-token", "Content-Type": "application/json" };
  const claims = await Worker.fetch(new Request("https://gymos.test/api/payment-claims", { headers: auth }), env);
  assert.equal(claims.status, 200);
  assert.equal((await claims.json()).data[0].memberName, "Maya");

  const claimId = "33333333-3333-4333-8333-333333333333";
  const memberId = "44444444-4444-4444-8444-444444444444";
  const approved = await Worker.fetch(new Request(`https://gymos.test/api/payment-claims/${claimId}/approve`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ memberId, amount: 300, method: "UPI", paidOn: "2024-01-01", note: "Bank transaction matched" }),
  }), env);
  assert.equal(approved.status, 200);
  const approvalCall = calls.find((call) => call.pathname.endsWith("review_whatsapp_payment_claim"));
  assert.equal(approvalCall.body.p_workspace_owner_user_id, OWNER_ID);
  assert.equal(approvalCall.body.p_reviewer_user_id, "22222222-2222-4222-8222-222222222222");
  assert.equal(approvalCall.body.p_member_id, memberId);
  assert.equal(approvalCall.body.p_amount, 300);
  assert.match(approvalCall.body.p_receipt_no, /^FW-R-/);

  const rejected = await Worker.fetch(new Request(`https://gymos.test/api/payment-claims/${claimId}/reject`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({ action: "reject", note: "Could not find the transfer" }),
  }), env);
  assert.equal(rejected.status, 200);
  const rejectCall = calls.filter((call) => call.pathname.endsWith("review_whatsapp_payment_claim")).at(-1);
  assert.equal(rejectCall.body.p_action, "reject");
  assert.equal(rejectCall.body.p_amount, null);
});

test("developer account provisioning reserves a role slot before Supabase Auth creation", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const calls = [];
  globalThis.fetch = async (request, init = {}) => {
    const url = new URL(typeof request === "string" ? request : request.url);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ pathname: url.pathname, method, body });
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: OWNER_ID, email: "developer@example.test", app_metadata: { role: "developer" } });
    }
    if (url.pathname === "/auth/v1/admin/users" && method === "GET") {
      return Response.json({ users: [
        { id: OWNER_ID, email: "developer@example.test", app_metadata: { role: "developer" }, user_metadata: { name: "Developer" } },
        { id: "22222222-2222-4222-8222-222222222222", email: "owner@example.test", app_metadata: { role: "trainer" }, user_metadata: { name: "Owner" } },
      ] });
    }
    if (url.pathname === "/rest/v1/rpc/reserve_trainer_account_slot") return Response.json(true);
    if (url.pathname === "/rest/v1/rpc/release_trainer_account_slot") return Response.json(true);
    if (url.pathname === "/auth/v1/admin/users" && method === "POST") {
      return Response.json({ user: { id: "33333333-3333-4333-8333-333333333333", email: body.email, app_metadata: body.app_metadata, user_metadata: body.user_metadata } });
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };
  const response = await Worker.fetch(new Request("https://gymos.test/api/developer/accounts", {
    method: "POST",
    headers: { Authorization: "Bearer developer-token", "Content-Type": "application/json" },
    body: JSON.stringify({ email: "second-owner@example.test", name: "Second Owner", password: "secure-test-password", role: "trainer" }),
  }), {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_ANON_KEY: "unit-test-anon",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
  });
  assert.equal(response.status, 201);
  const reservation = calls.find((call) => call.pathname.endsWith("reserve_trainer_account_slot"));
  assert.deepEqual(reservation.body.p_known_account_ids, ["22222222-2222-4222-8222-222222222222"]);
  assert.equal(reservation.body.p_role, "trainer");
  assert.equal(calls.findIndex((call) => call.pathname.endsWith("reserve_trainer_account_slot")) <
    calls.findIndex((call) => call.pathname === "/auth/v1/admin/users" && call.method === "POST"), true);
  assert.equal(calls.some((call) => call.pathname.endsWith("release_trainer_account_slot")), true);
});
