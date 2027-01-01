import assert from "node:assert/strict";
import { test } from "node:test";
import Worker, { dispatchReceiptChannelDeliveries, dispatchReceiptDeliveries, supabaseRaw } from "../src/index.js";

function gymToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function memberFixture(dueDate = addDays(gymToday(), 3)) {
  return {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    owner_user_id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    reg_no: "FW-901",
    name: "Reminder Test Member",
    phone: "9000000001",
    age: 30,
    gender: "Other",
    join_date: gymToday(),
    weight_kg: 80,
    height_cm: 180,
    bmi: 24.69,
    goal: "General Fitness",
    plan_type: "1 Month",
    membership_start: gymToday(),
    membership_due: dueDate,
    fees_amount: 1000,
    payment_status: "Pending",
    status: "Active",
    sms_sent_3days: false,
    sms_reminder_opt_in: true,
    whatsapp_reminder_opt_in: true,
    training_type: "General",
    address: "",
    partial_paid_amount: 0,
    opening_balance_amount: 0,
    balance_amount: 1000,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

function receiptPdfLookup(url, amount = 900, receiptNo = "FW-R-TEST") {
  if (url.pathname === "/rest/v1/payment_receipt_channel_deliveries") {
    return Response.json([{ receipt_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      member_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      owner_user_id: "ffffffff-ffff-4fff-8fff-ffffffffffff" }]);
  }
  if (url.pathname === "/rest/v1/payment_receipts") {
    return Response.json([{ receipt_no: receiptNo, amount, paid_on: gymToday(), method: "Cash" }]);
  }
  if (url.pathname === "/rest/v1/members") return Response.json([{ reg_no: "FW-901" }]);
  return null;
}

function addDays(date, number) {
  const [year, month, day] = date.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1, day + number));
  return target.toISOString().slice(0, 10);
}

function memberWithinDateWindow(url, member) {
  const filter = url.searchParams.get("and") ?? "";
  const match = filter.match(/membership_due\.gte\.(\d{4}-\d{2}-\d{2}),membership_due\.lte\.(\d{4}-\d{2}-\d{2})/);
  return Boolean(match && member.membership_due >= match[1] && member.membership_due <= match[2]);
}

test("receipt delivery keeps its original key across a gateway outage and reconnection", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const delivery = {
    delivery_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    recipient_phone: "9000000001",
    message_body: "Payment received: ₹100.",
  };
  const receipt = { receiptNo: "FW-R-100", memberCode: "FW-901", amount: "100.00", paidOn: gymToday(), method: "Cash" };
  const env = { SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "fixture" };
  let connected = false;
  const sent = [];
  const outcomes = [];
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(request);
    if (url.pathname === "/rest/v1/whatsapp_sessions") {
      return Response.json([{ value: {
        whatsapp_enabled: "true", whatsapp_provider: "self_hosted",
        whatsapp_auto_reminder_paused: "true",
        whatsapp_gateway_url: "https://wa.test", whatsapp_gateway_token: "fixture",
      } }]);
    }
    if (url.pathname === "/rest/v1/rpc/claim_payment_receipt_deliveries") {
      return Response.json([{ ...delivery, lease_token: connected ? "retry-lease" : "first-lease" }]);
    }
    if (url.pathname === "/rest/v1/rpc/finish_payment_receipt_delivery") {
      outcomes.push(JSON.parse(init.body));
      return Response.json(true);
    }
    if (url.pathname === "/rest/v1/payment_receipt_deliveries") return Response.json([{ receipt_document: receipt }]);
    assert.equal(url.href, "https://wa.test/send-receipt");
    sent.push(JSON.parse(init.body));
    return connected
      ? Response.json({ success: true, messageId: "gateway-receipt" })
      : Response.json({ success: false, code: "WHATSAPP_GATEWAY_NOT_CONNECTED", retryable: true }, { status: 503 });
  };

  assert.equal(await dispatchReceiptDeliveries(env), 0);
  connected = true;
  assert.equal(await dispatchReceiptDeliveries(env), 1);
  assert.deepEqual(sent, Array.from({ length: 2 }, () => ({
    to: "919000000001", message: delivery.message_body, idempotencyKey: delivery.delivery_id, receipt,
  })));
  assert.deepEqual(outcomes.map(({ p_status, p_lease_token }) => [p_status, p_lease_token]), [
    ["pending", "first-lease"], ["sent", "retry-lease"],
  ]);
  assert.equal(outcomes[1].p_provider_request_id, "gateway-receipt");
});

test("email receipt uses a stable provider idempotency key and records the accepted result", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const delivery = {
    delivery_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    lease_token: "email-lease",
    channel: "email",
    recipient: "member@example.test",
    subject: "Fitness World payment receipt FW-R-TEST",
    message_body: "Receipt FW-R-TEST. Amount received: ₹900.",
  };
  const calls = [];
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(request);
    calls.push({ url, init });
    if (url.pathname === "/rest/v1/rpc/claim_payment_receipt_channel_deliveries") return Response.json([delivery]);
    if (url.pathname === "/rest/v1/rpc/finish_payment_receipt_channel_delivery") return Response.json(true);
    const lookup = receiptPdfLookup(url);
    if (lookup) return lookup;
    assert.equal(url.href, "https://api.resend.com/emails");
    return Response.json({ id: "resend-receipt-123" });
  };
  const sent = await dispatchReceiptChannelDeliveries({
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_SERVICE_ROLE_KEY: "fixture",
    RESEND_API_KEY: "fixture",
    OWNER_REPORT_FROM_EMAIL: "Fitness World <receipts@example.test>",
  }, ["email"]);
  assert.equal(sent, 1);
  const provider = calls.find(({ url }) => url.hostname === "api.resend.com");
  assert.equal(provider.init.headers["Idempotency-Key"], `fitness-world-payment-receipt-${delivery.delivery_id}`);
  const email = JSON.parse(provider.init.body);
  assert.deepEqual({ from: email.from, to: email.to, subject: email.subject, text: email.text }, {
    from: "Fitness World <receipts@example.test>",
    to: [delivery.recipient],
    subject: delivery.subject,
    text: delivery.message_body,
  });
  assert.equal(email.attachments.length, 1);
  assert.equal(email.attachments[0].filename, "Fitness-World-FW-R-TEST.pdf");
  assert.ok(email.attachments[0].content.startsWith("JVBERi0"));
  const finish = JSON.parse(calls.find(({ url }) => url.pathname === "/rest/v1/rpc/finish_payment_receipt_channel_delivery").init.body);
  assert.deepEqual([finish.p_status, finish.p_provider_request_id, finish.p_lease_token], ["sent", "resend-receipt-123", "email-lease"]);
});

test("email receipt retries a temporary provider rejection with the same idempotency key", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const deliveryId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  let claimCount = 0;
  let providerCount = 0;
  const providerKeys = [];
  const outcomes = [];
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(request);
    if (url.pathname === "/rest/v1/rpc/claim_payment_receipt_channel_deliveries") {
      claimCount += 1;
      return Response.json([{
        delivery_id: deliveryId,
        lease_token: `email-lease-${claimCount}`,
        channel: "email",
        recipient: "member@example.test",
        subject: "Fitness World payment receipt FW-R-RETRY",
        message_body: "Receipt FW-R-RETRY. Amount received: ₹900.",
      }]);
    }
    if (url.pathname === "/rest/v1/rpc/finish_payment_receipt_channel_delivery") {
      outcomes.push(JSON.parse(init.body));
      return Response.json(true);
    }
    const lookup = receiptPdfLookup(url, 900, "FW-R-RETRY");
    if (lookup) return lookup;
    assert.equal(url.href, "https://api.resend.com/emails");
    providerCount += 1;
    providerKeys.push(init.headers["Idempotency-Key"]);
    return providerCount === 1
      ? Response.json({ message: "temporary provider error" }, { status: 503 })
      : Response.json({ id: "resend-receipt-retry" });
  };
  const env = {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_SERVICE_ROLE_KEY: "fixture",
    RESEND_API_KEY: "fixture",
    OWNER_REPORT_FROM_EMAIL: "Fitness World <receipts@example.test>",
  };

  assert.equal(await dispatchReceiptChannelDeliveries(env, ["email"]), 0);
  assert.equal(await dispatchReceiptChannelDeliveries(env, ["email"]), 1);
  assert.deepEqual(outcomes.map(({ p_status, p_lease_token }) => [p_status, p_lease_token]), [
    ["pending", "email-lease-1"], ["sent", "email-lease-2"],
  ]);
  assert.deepEqual(providerKeys, [
    `fitness-world-payment-receipt-${deliveryId}`,
    `fitness-world-payment-receipt-${deliveryId}`,
  ]);
});

test("recorded payment does not email a receipt when WhatsApp delivery is unavailable", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const ownerId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  const member = { ...memberFixture(), owner_user_id: ownerId, email: "member@example.test" };
  const delivery = {
    delivery_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    lease_token: "payment-request-lease",
    channel: "email",
    recipient: member.email,
    subject: "Fitness World payment receipt FW-R-IMMEDIATE",
    message_body: "Fitness World payment receipt FW-R-IMMEDIATE. Amount received: ₹100.",
  };
  const providerRecipients = [];
  const completed = [];
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(typeof request === "string" ? request : request.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: ownerId, email: "trainer@example.test", app_metadata: { role: "trainer" } });
    }
    if (url.pathname === "/rest/v1/trainer_workspace_members") return Response.json([]);
    if (url.pathname === "/rest/v1/members") return Response.json([member]);
    if (url.pathname === "/rest/v1/rpc/collect_member_payment_atomic") {
      const input = JSON.parse(init.body);
      assert.equal(input.p_member_id, member.id);
      return Response.json({
        receipt: {
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          member_id: member.id,
          owner_user_id: ownerId,
          receipt_no: "FW-R-IMMEDIATE",
          paid_on: gymToday(),
          amount: 100,
          method: "Cash",
          note: "",
          created_at: new Date().toISOString(),
        },
        member: { ...member, partial_paid_amount: 100, balance_amount: 900 },
      });
    }
    if (url.pathname === "/rest/v1/whatsapp_sessions") {
      return Response.json([{ value: { sms_enabled: "false", whatsapp_enabled: "false" } }]);
    }
    if (url.pathname === "/rest/v1/rpc/claim_payment_receipt_channel_deliveries") return Response.json([delivery]);
    if (url.pathname === "/rest/v1/rpc/finish_payment_receipt_channel_delivery") {
      completed.push(JSON.parse(init.body));
      return Response.json(true);
    }
    if (url.pathname === "/rest/v1/payment_receipt_channel_deliveries" ||
        url.pathname === "/rest/v1/payment_receipts") {
      return receiptPdfLookup(url, 100, "FW-R-IMMEDIATE");
    }
    assert.equal(url.href, "https://api.resend.com/emails");
    providerRecipients.push(JSON.parse(init.body).to);
    return Response.json({ id: "resend-immediate-receipt" });
  };
  const pending = [];
  const response = await Worker.fetch(new Request(`https://gymos.test/api/members/${member.id}/payments`, {
    method: "POST",
    headers: { Authorization: "Bearer unit-test-access-token", "Content-Type": "application/json" },
    body: JSON.stringify({
      paidOn: gymToday(), amount: 100, method: "Cash", note: "", receiptNo: "FW-R-IMMEDIATE",
      idempotencyKey: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    }),
  }), {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_ANON_KEY: "unit-test-publishable-key",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
    RESEND_API_KEY: "unit-test-resend-key",
    OWNER_REPORT_FROM_EMAIL: "Fitness World <receipts@example.test>",
  }, { waitUntil: (promise) => pending.push(promise) });

  assert.equal(response.status, 201);
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  assert.deepEqual(providerRecipients, []);
  assert.deepEqual(completed, []);
});

test("SMS receipt uses configured provider and records its request ID", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const delivery = {
    delivery_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    lease_token: "sms-lease",
    channel: "sms",
    recipient: "9000000002",
    subject: "Fitness World payment receipt FW-R-TEST",
    message_body: "Fitness World receipt FW-R-TEST: ₹900 received.",
  };
  const calls = [];
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(request);
    calls.push({ url, init });
    if (url.pathname === "/rest/v1/rpc/claim_payment_receipt_channel_deliveries") return Response.json([delivery]);
    if (url.pathname === "/rest/v1/rpc/finish_payment_receipt_channel_delivery") return Response.json(true);
    if (url.pathname === "/rest/v1/whatsapp_sessions") return Response.json([{ value: { sms_enabled: "true", fast2sms_api_key: "fixture" } }]);
    assert.equal(url.href, "https://www.fast2sms.com/dev/bulkV2");
    assert.equal(init.headers["X-F2S-Duplicate-Key"], `fitness-world-receipt-${delivery.delivery_id}`);
    return Response.json({ return: true, request_id: "fast2sms-receipt-123" });
  };
  const sent = await dispatchReceiptChannelDeliveries({
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_SERVICE_ROLE_KEY: "fixture",
  }, ["sms"]);
  assert.equal(sent, 1);
  const provider = calls.find(({ url }) => url.hostname === "www.fast2sms.com");
  assert.equal(JSON.parse(provider.init.body).numbers, delivery.recipient);
  const finish = JSON.parse(calls.find(({ url }) => url.pathname === "/rest/v1/rpc/finish_payment_receipt_channel_delivery").init.body);
  assert.deepEqual([finish.p_status, finish.p_provider_request_id, finish.p_lease_token], ["sent", "fast2sms-receipt-123", "sms-lease"]);
});

test("Supabase write failures are returned without replaying the mutation", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  let attempts = 0;
  globalThis.fetch = async () => {
    attempts += 1;
    return Response.json({ message: "Temporarily unavailable" }, { status: 503 });
  };
  await assert.rejects(supabaseRaw(
    { SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "fixture" },
    "/members", { method: "PATCH", body: "{}" },
  ), { code: "SUPABASE_REQUEST_FAILED", message: "Temporarily unavailable" });
  assert.equal(attempts, 1);
});

test("scheduled Worker dispatches a carried balance on the database slot and honors channel consent", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const member = memberFixture(addDays(gymToday(), 30));
  const scheduledFor = addDays(gymToday(), -2);
  const deliveryId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  let sends = 0;
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(request);
    if (url.pathname === "/rest/v1/whatsapp_sessions") return Response.json([{ value: {
      sms_enabled: "true", fast2sms_api_key: "fixture", whatsapp_enabled: "true",
      whatsapp_provider: "self_hosted", whatsapp_gateway_url: "https://wa.test", whatsapp_gateway_token: "fixture",
    } }]);
    if (url.pathname === "/rest/v1/rpc/list_overdue_balance_reminder_members") {
      assert.equal(url.searchParams.get("p_today"), gymToday());
      return Response.json([{
        id: member.id, owner_user_id: member.owner_user_id, phone: member.phone,
        sms_reminder_opt_in: false, whatsapp_reminder_opt_in: true, scheduled_for: scheduledFor,
      }]);
    }
    if (url.pathname === "/rest/v1/rpc/claim_notification_delivery") {
      assert.deepEqual(JSON.parse(init.body), {
        p_owner_user_id: member.owner_user_id, p_member_id: member.id,
        p_reminder_type: "balance_overdue", p_channel: "whatsapp", p_scheduled_for: scheduledFor,
      });
      return Response.json([{ delivery_id: deliveryId, lease_token: "receipt-lease" }]);
    }
    if (url.pathname === "/rest/v1/rpc/finish_notification_delivery") {
      assert.equal(JSON.parse(init.body).p_succeeded, true);
      return Response.json(true);
    }
    if (url.hostname === "wa.test" && url.pathname === "/status") return Response.json({ status: "connected" });
    if (url.hostname === "wa.test" && url.pathname === "/send") {
      assert.equal(JSON.parse(init.body).idempotencyKey, deliveryId);
      assert.match(JSON.parse(init.body).message, /overdue balance/);
      sends += 1;
      return Response.json({ success: true, messageId: "whatsapp-accepted" });
    }
    if (url.pathname === "/rest/v1/rpc/expire_stale_notification_deliveries") return Response.json(0);
    return Response.json([]);
  };
  const pending = [];
  await Worker.scheduled(
    { cron: "*/10 * * * *" },
    { SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "fixture" },
    { waitUntil: (promise) => pending.push(promise) },
  );
  await Promise.all(pending);
  assert.equal(sends, 1);
});

test("scheduled reminders send only with per-channel consent and retry a rejected channel without duplicating the successful one", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const settings = {
    sms_enabled: "true",
    whatsapp_enabled: "true",
    whatsapp_provider: "self_hosted",
    whatsapp_gateway_url: "https://wa.test",
    whatsapp_gateway_token: "unit-test-token",
    fast2sms_api_key: "unit-test-sms-key",
  };
  const member = memberFixture();
  const rows = new Map();
  const providerSends = { sms: 0, whatsapp: 0 };
  let reminderStatusUpdates = 0;
  let whatsappShouldReject = true;
  let workspaceSmsPaused = false;

  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(typeof request === "string" ? request : request.url);
    const method = init.method ?? "GET";

    if (url.pathname === "/rest/v1/whatsapp_sessions") {
      return Response.json([{ value: settings }]);
    }
    if (url.pathname === "/rest/v1/gym_reminder_preferences") {
      return Response.json([{ workspace_owner_user_id: member.owner_user_id, sms_paused: workspaceSmsPaused }]);
    }

    if (url.pathname === "/rest/v1/members") {
      if (method === "PATCH") {
        reminderStatusUpdates += 1;
        return new Response(null, { status: 204 });
      }
      if (url.searchParams.has("and")) return Response.json(memberWithinDateWindow(url, member) ? [member] : []);
      return Response.json([]);
    }

    if (url.pathname === "/rest/v1/rpc/expire_stale_notification_deliveries") {
      return Response.json(0);
    }
    if (url.pathname === "/rest/v1/rpc/claim_payment_receipt_deliveries") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/claim_payment_receipt_channel_deliveries") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/list_overdue_balance_reminder_members") return Response.json([]);

    if (url.pathname === "/rest/v1/rpc/claim_notification_delivery") {
      const input = JSON.parse(init.body);
      const key = `${input.p_reminder_type}:${input.p_channel}:${input.p_scheduled_for}`;
      const current = rows.get(key);
      if (current?.status === "sent" || current?.status === "sending" || current?.status === "unknown") {
        return Response.json([]);
      }
      const attempt = (current?.attempt ?? 0) + 1;
      const record = {
        status: "sending",
        attempt,
        deliveryId: `delivery-${input.p_channel}`,
        leaseToken: `lease-${input.p_channel}-${attempt}`,
        key,
      };
      rows.set(key, record);
      return Response.json([{
        delivery_id: record.deliveryId,
        lease_token: record.leaseToken,
        attempt_count: attempt,
      }]);
    }

    if (url.pathname === "/rest/v1/rpc/finish_notification_delivery") {
      const input = JSON.parse(init.body);
      const record = [...rows.values()].find((value) => value.deliveryId === input.p_delivery_id);
      assert.ok(record);
      assert.equal(record.leaseToken, input.p_lease_token);
      record.status = input.p_succeeded ? "sent" : input.p_ambiguous ? "unknown" : input.p_retryable ? "pending" : "failed";
      return Response.json(true);
    }

    if (url.hostname === "www.fast2sms.com") {
      providerSends.sms += 1;
      return Response.json({ return: true, request_id: `sms-${providerSends.sms}` });
    }

    if (url.hostname === "wa.test" && url.pathname === "/status") {
      return Response.json({ status: "ok" });
    }

    if (url.hostname === "wa.test" && url.pathname === "/send") {
      providerSends.whatsapp += 1;
      if (whatsappShouldReject) {
        whatsappShouldReject = false;
        return Response.json({ success: false }, { status: 400 });
      }
      return Response.json({ success: true, messageId: `whatsapp-${providerSends.whatsapp}` });
    }

    throw new Error(`Unexpected request ${method} ${url.href}`);
  };

  const env = {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
  };

  async function runScheduledRetry() {
    const pending = [];
    await Worker.scheduled({ cron: "*/10 * * * *" }, env, { waitUntil: (promise) => pending.push(promise) });
    await Promise.all(pending);
  }

  await runScheduledRetry();
  assert.deepEqual(providerSends, { sms: 1, whatsapp: 1 });
  assert.equal(rows.get(`renewal_3day:sms:${gymToday()}`).status, "sent");
  assert.equal(rows.get(`renewal_3day:whatsapp:${gymToday()}`).status, "failed");

  await runScheduledRetry();
  assert.deepEqual(providerSends, { sms: 1, whatsapp: 2 });
  assert.equal(rows.get(`renewal_3day:sms:${gymToday()}`).status, "sent");
  assert.equal(rows.get(`renewal_3day:whatsapp:${gymToday()}`).status, "sent");
  assert.equal(reminderStatusUpdates, 2);

  rows.clear();
  workspaceSmsPaused = true;
  await runScheduledRetry();
  assert.deepEqual(providerSends, { sms: 1, whatsapp: 3 });
  assert.equal(rows.has(`renewal_3day:sms:${gymToday()}`), false);
});

test("scheduled reminders do not send when a member has not agreed to either channel", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  let providerSends = 0;
  const member = { ...memberFixture(), sms_reminder_opt_in: false, whatsapp_reminder_opt_in: false };
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(typeof request === "string" ? request : request.url);
    if (url.pathname === "/rest/v1/whatsapp_sessions") {
      return Response.json([{ value: {
        sms_enabled: "true",
        whatsapp_enabled: "true",
        whatsapp_provider: "self_hosted",
        whatsapp_gateway_url: "https://wa.test",
        whatsapp_gateway_token: "unit-test-token",
        fast2sms_api_key: "unit-test-sms-key",
      } }]);
    }
    if (url.pathname === "/rest/v1/members" && url.searchParams.has("and")) {
      return Response.json(memberWithinDateWindow(url, member) ? [member] : []);
    }
    if (url.pathname === "/rest/v1/members") return Response.json([]);
    if (url.pathname.includes("/rpc/")) return Response.json([]);
    if (url.hostname === "wa.test" && url.pathname === "/status") return Response.json({ status: "ok" });
    if (url.hostname === "www.fast2sms.com" || (url.hostname === "wa.test" && url.pathname === "/send")) {
      providerSends += 1;
      return Response.json({ return: true, success: true });
    }
    throw new Error(`Unexpected request ${init.method ?? "GET"} ${url.href}`);
  };

  const pending = [];
  await Worker.scheduled(
    { cron: "*/10 * * * *" },
    { SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role" },
    { waitUntil: (promise) => pending.push(promise) },
  );
  await Promise.all(pending);
  assert.equal(providerSends, 0);
});

test("trainer reminder issue API scopes its list to the verified trainer and returns safe delivery details", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const ownerId = "ffffffff-ffff-4fff-8fff-ffffffffffff";
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(typeof request === "string" ? request : request.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: ownerId, email: "trainer@example.test", app_metadata: { role: "trainer" } });
    }
    if (url.pathname === "/rest/v1/trainer_workspace_members") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/list_notification_delivery_issues") {
      assert.equal(init.method, "POST");
      assert.deepEqual(JSON.parse(init.body), { p_owner_user_id: ownerId });
      return Response.json([{
        delivery_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        member_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        reminder_type: "renewal_due",
        channel: "sms",
        scheduled_for: gymToday(),
        status: "unknown",
        attempt_count: 1,
        next_attempt_at: new Date().toISOString(),
        last_error_code: "DELIVERY_RESULT_UNKNOWN",
        updated_at: new Date().toISOString(),
      }]);
    }
    if (url.pathname === "/rest/v1/rpc/review_notification_delivery_issue") {
      assert.deepEqual(JSON.parse(init.body), {
        p_owner_user_id: ownerId,
        p_delivery_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      });
      return Response.json(true);
    }
    throw new Error(`Unexpected request ${url.href}`);
  };

  const response = await Worker.fetch(new Request("https://gymos.test/api/notifications/reminder-issues", {
    headers: { Authorization: "Bearer unit-test-access-token" },
  }), {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_ANON_KEY: "unit-test-publishable-key",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
  });

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.data[0].memberId, "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
  assert.equal(payload.data[0].status, "unknown");
  assert.equal("phone" in payload.data[0], false);
  assert.equal("message" in payload.data[0], false);

  const reviewResponse = await Worker.fetch(new Request(
    "https://gymos.test/api/notifications/reminder-issues/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/review",
    { method: "POST", headers: { Authorization: "Bearer unit-test-access-token" } },
  ), {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_ANON_KEY: "unit-test-publishable-key",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
  });
  assert.equal(reviewResponse.status, 200);
  assert.deepEqual((await reviewResponse.json()).data, { reviewed: true });
});

test("self-hosted WhatsApp gateway outage stays queued and succeeds after reconnection", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const member = { ...memberFixture(), sms_reminder_opt_in: false, whatsapp_reminder_opt_in: true };
  const rows = new Map();
  let gatewayConnected = false;

  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(typeof request === "string" ? request : request.url);
    const method = init.method ?? "GET";

    if (url.pathname === "/rest/v1/whatsapp_sessions") {
      return Response.json([{
        value: {
          sms_enabled: "false",
          whatsapp_enabled: "true",
          whatsapp_provider: "self_hosted",
          whatsapp_gateway_url: "https://wa.test",
          whatsapp_gateway_token: "unit-test-token",
        },
      }]);
    }
    if (url.pathname === "/rest/v1/members") {
      if (method === "PATCH") return new Response(null, { status: 204 });
      if (url.searchParams.has("and")) return Response.json(memberWithinDateWindow(url, member) ? [member] : []);
      return Response.json([]);
    }
    if (url.pathname === "/rest/v1/gym_reminder_preferences") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/expire_stale_notification_deliveries") return Response.json(0);
    if (url.pathname === "/rest/v1/rpc/claim_payment_receipt_deliveries") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/list_overdue_balance_reminder_members") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/claim_notification_delivery") {
      const input = JSON.parse(init.body);
      const key = `${input.p_reminder_type}:${input.p_channel}:${input.p_scheduled_for}`;
      const current = rows.get(key);
      if (current?.status === "sent" || current?.status === "sending" || current?.status === "unknown") {
        return Response.json([]);
      }
      const attempt = (current?.attempt ?? 0) + 1;
      const record = { deliveryId: "wa-reconnect-1", leaseToken: `lease-${attempt}`, attempt, status: "sending" };
      rows.set(key, record);
      return Response.json([{ delivery_id: record.deliveryId, lease_token: record.leaseToken, attempt_count: attempt }]);
    }
    if (url.pathname === "/rest/v1/rpc/finish_notification_delivery") {
      const input = JSON.parse(init.body);
      const record = rows.get(`renewal_3day:whatsapp:${gymToday()}`);
      assert.ok(record);
      record.status = input.p_succeeded ? "sent" : input.p_ambiguous ? "unknown" : input.p_retryable ? "pending" : "failed";
      record.lastErrorCode = input.p_error_code;
      return Response.json(true);
    }
    if (url.hostname === "wa.test" && url.pathname === "/status") {
      return Response.json({ status: gatewayConnected ? "connected" : "qr_ready", qrReady: !gatewayConnected });
    }
    if (url.hostname === "wa.test" && url.pathname === "/send") {
      if (!gatewayConnected) {
        return Response.json({
          success: false,
          code: "WHATSAPP_GATEWAY_NOT_CONNECTED",
          retryable: true,
          error: "WhatsApp gateway is not connected.",
        }, { status: 503 });
      }
      return Response.json({ success: true, messageId: "wa-sent-after-reconnect" });
    }
    throw new Error(`Unexpected request ${method} ${url.href}`);
  };

  const env = {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
  };

  const pending1 = [];
  await Worker.scheduled({ cron: "*/10 * * * *" }, env, { waitUntil: (p) => pending1.push(p) });
  await Promise.all(pending1);
  assert.equal(rows.get(`renewal_3day:whatsapp:${gymToday()}`).status, "pending");
  assert.equal(rows.get(`renewal_3day:whatsapp:${gymToday()}`).lastErrorCode, "WHATSAPP_GATEWAY_NOT_CONNECTED");

  gatewayConnected = true;
  const pending2 = [];
  await Worker.scheduled({ cron: "*/10 * * * *" }, env, { waitUntil: (p) => pending2.push(p) });
  await Promise.all(pending2);
  assert.equal(rows.get(`renewal_3day:whatsapp:${gymToday()}`).status, "sent");
});

test("developer diagnostics never leak secrets over HTTP and status returns safe reminder availability", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  let savedSettings = {};
  globalThis.fetch = async (request, init = {}) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(typeof request === "string" ? request : request.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: "11111111-1111-4111-8111-111111111111", email: "dev@example.test", app_metadata: { role: "developer" } });
    }
    if (url.pathname === "/auth/v1/admin/users") {
      return Response.json({ users: [] });
    }
    if (url.pathname === "/rest/v1/members" || url.pathname === "/rest/v1/attendance") {
      return new Response(null, { status: 200, headers: { "content-range": "0-0/0" } });
    }
    if (url.pathname === "/rest/v1/whatsapp_sessions") {
      if ((init.method ?? "GET") === "POST") {
        savedSettings = JSON.parse(init.body).value;
        return Response.json([{ key: "system_config_settings", value: savedSettings }]);
      }
      return Response.json(Object.keys(savedSettings).length > 0 ? [{ value: savedSettings }] : []);
    }
    if (url.hostname === "wa.test" && url.pathname === "/status") {
      return Response.json({ success: true, status: "qr_ready", qrReady: false, qrRetries: 0 });
    }
    throw new Error(`Unexpected request ${init.method ?? "GET"} ${url.href}`);
  };

  const env = {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_ANON_KEY: "unit-test-anon",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
    FAST2SMS_API_KEY: "secret-fast2sms",
    WHATSAPP_GATEWAY_URL: "https://wa.test",
    WHATSAPP_GATEWAY_TOKEN: "secret-wa-token",
  };

  const diagRes = await Worker.fetch(new Request("https://gymos.test/api/developer/diagnostics", {
    headers: { Authorization: "Bearer dev-token" },
  }), env);
  assert.equal(diagRes.status, 200);
  const diag = (await diagRes.json()).data;
  assert.equal(diag.smsConfigured, true);
  assert.equal(diag.whatsAppConfigured, true);
  assert.equal(diag.settings.whatsapp_provider, "self_hosted");
  assert.equal(diag.settings.fast2sms_api_key, "");
  assert.equal(diag.settings.whatsapp_gateway_token, "");

  const saveRes = await Worker.fetch(new Request("https://gymos.test/api/developer/settings", {
    method: "POST",
    headers: { Authorization: "Bearer dev-token", "Content-Type": "application/json" },
    body: JSON.stringify({
      sms_enabled: "true",
      fast2sms_api_key: "",
      whatsapp_gateway_url: "https://wa.test/",
      whatsapp_gateway_token: "db-wa-secret",
    }),
  }), env);
  assert.equal(saveRes.status, 200);
  assert.equal(savedSettings.whatsapp_gateway_url, "https://wa.test");
  assert.equal(savedSettings.fast2sms_api_key, undefined);
  assert.equal(savedSettings.whatsapp_gateway_token, "db-wa-secret");

  // Re-saving with blank secret preserves existing DB secret instead of wiping it.
  await Worker.fetch(new Request("https://gymos.test/api/developer/settings", {
    method: "POST",
    headers: { Authorization: "Bearer dev-token", "Content-Type": "application/json" },
    body: JSON.stringify({ sms_enabled: "false", whatsapp_gateway_token: "" }),
  }), env);
  assert.equal(savedSettings.whatsapp_gateway_token, "db-wa-secret");
  assert.equal(savedSettings.sms_enabled, "false");

  const statusRes = await Worker.fetch(new Request("https://gymos.test/api/whatsapp-gateway/status", {
    headers: { Authorization: "Bearer dev-token" },
  }), env);
  assert.equal(statusRes.status, 200);
  const statusData = (await statusRes.json()).data;
  assert.equal(statusData.status, "qr_ready");
  assert.equal(statusData.smsEnabled, false);
  assert.equal(statusData.smsConfigured, true);
  assert.equal(statusData.whatsAppConfigured, true);
});

test("Worker refuses an insecure WhatsApp gateway URL before forwarding its bearer token", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  let gatewayRequests = 0;
  globalThis.fetch = async (request) => {
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/gym_smsgate_settings") return Response.json([]);
    if (new URL(typeof request === "string" ? request : request.url).pathname === "/rest/v1/payment_receipt_channel_deliveries") return Response.json([{owner_user_id: "fixture-owner"}]);
    const url = new URL(typeof request === "string" ? request : request.url);
    if (url.pathname === "/auth/v1/user") {
      return Response.json({
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        email: "trainer@example.test",
        app_metadata: { role: "trainer" },
      });
    }
    if (url.pathname === "/rest/v1/whatsapp_sessions") {
      return Response.json([{ value: {
        whatsapp_gateway_url: "http://untrusted.example",
        whatsapp_gateway_token: "unit-test-secret",
      } }]);
    }
    if (url.pathname === "/rest/v1/trainer_workspace_members") return Response.json([]);
    if (url.hostname === "untrusted.example") gatewayRequests += 1;
    throw new Error(`Unexpected request ${url.href}`);
  };

  const response = await Worker.fetch(new Request("https://gymos.test/api/whatsapp-gateway/status", {
    headers: { Authorization: "Bearer trainer-token" },
  }), {
    SUPABASE_URL: "https://gymos.test",
    SUPABASE_ANON_KEY: "unit-test-anon",
    SUPABASE_SERVICE_ROLE_KEY: "unit-test-service-role",
  });

  assert.equal(response.status, 200);
  const data = (await response.json()).data;
  assert.equal(data.status, "unconfigured");
  assert.equal(data.gatewayUrl, "");
  assert.equal(gatewayRequests, 0);
});
