import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { monitorGatewayHealth } from "../src/index.js";

test("gateway health needs two failures, alerts the developer and trainers once, and records recovery", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const env = {
    SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "test-key",
    WHATSAPP_GATEWAY_URL: "https://gym-gateway.test",
    RESEND_API_KEY: "test-resend-key", OWNER_REPORT_FROM_EMAIL: "alerts@fitness.test",
  };
  const incidentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const deliveries = [];
  const sent = [];
  let failureCount = 0;
  let activeIncident = null;
  let gatewayOnline = false;
  let gatewayDiskFreeMb = 14_000;
  let recordedMetrics = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/admin/users") return Response.json({ users: [
      { id: "11111111-1111-4111-8111-111111111111", email: "trainer@gym.test", app_metadata: { role: "trainer" } }
    ] });
    if (url.hostname === "gym-gateway.test") {
      return gatewayOnline ? Response.json({ status: "connected", uptimeSeconds: 120,
        memoryRssMb: 90, diskTotalMb: 15000, diskFreeMb: gatewayDiskFreeMb }) : Response.json({ status: "disconnected" });
    }
    if (url.pathname === "/rest/v1/whatsapp_sessions") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/record_gateway_health_check") {
      const body = JSON.parse(init.body);
      const status = body.p_status;
      recordedMetrics = body;
      failureCount = status === "connected" ? 0 : failureCount + 1;
      activeIncident = status === "connected" ? null : failureCount >= 2 ? incidentId : null;
      return Response.json({ status, failure_count: failureCount, active_incident_id: activeIncident });
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && init.method === "POST") {
      const row = JSON.parse(init.body);
      if (!deliveries.some((delivery) => delivery.incident_id === row.incident_id && delivery.recipient_email === row.recipient_email)) {
        const id = deliveries.length ? `cccccccc-cccc-4ccc-8ccc-${String(deliveries.length).padStart(12, "0")}` : "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        deliveries.push({ ...row, id, status: "pending", attempts: 0 });
      }
      return new Response(null, { status: 201 });
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && (!init.method || init.method === "GET")) {
      return Response.json(deliveries.filter((delivery) => delivery.status !== "sent"));
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && init.method === "PATCH") {
      Object.assign(deliveries.find((delivery) => delivery.id === url.searchParams.get("id")?.slice(3)), JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (url.hostname === "api.resend.com") {
      sent.push({ headers: init.headers, body: JSON.parse(init.body) });
      return Response.json({ id: "email-1" });
    }
    throw new Error(`Unexpected request: ${init.method ?? "GET"} ${url}`);
  };

  assert.equal((await monitorGatewayHealth(env)).failureCount, 1);
  assert.equal(sent.length, 0);
  assert.equal((await monitorGatewayHealth(env)).failureCount, 2);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map((message) => message.body.to[0]), ["digimartrix26@gmail.com", "trainer@gym.test"]);
  assert.ok(sent.some((message) => message.headers["Idempotency-Key"] === "fitness-world-gateway-health-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"));
  await monitorGatewayHealth(env);
  assert.equal(sent.length, 2);
  gatewayOnline = true;
  assert.equal((await monitorGatewayHealth(env)).status, "connected");
  assert.equal(activeIncident, null);
  assert.equal(recordedMetrics.p_memory_rss_mb, 90);
  assert.equal(recordedMetrics.p_disk_free_mb, 14000);

  gatewayDiskFreeMb = 512;
  const lowDisk = await monitorGatewayHealth(env);
  assert.equal(lowDisk.status, "connected");
  assert.equal(lowDisk.diskAlert.configured, true);
  assert.equal(lowDisk.diskAlert.sent, 1);
  assert.equal(sent.length, 3);
  assert.equal(sent.at(-1).body.to[0], "digimartrix26@gmail.com");
  assert.equal(sent.at(-1).body.subject, "Fitness World VPS disk space is low");
  assert.match(sent.at(-1).body.text, /512 MiB free/);
  await monitorGatewayHealth(env);
  assert.equal(sent.length, 3, "a sustained low-disk condition sends only one warning per day");
});

test("gateway incident emails use the configured Apps Script contract without sending an extra alert on recovery", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const env = {
    SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "test-key",
    WHATSAPP_GATEWAY_URL: "https://gym-gateway.test", WHATSAPP_PROVIDER: "self_hosted",
    GYMOS_MAIL_SCRIPT_URL: "https://script.google.com/macros/s/test/exec", GYMOS_MAIL_SECRET: "test-shared-secret",
  };
  const deliveries = [];
  const sent = [];
  let failureCount = 0;
  let gatewayOnline = false;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/admin/users") return Response.json({ users: [
      { id: "11111111-1111-4111-8111-111111111111", email: "trainer@gym.test", app_metadata: { role: "trainer" } },
    ] });
    if (url.hostname === "gym-gateway.test") return gatewayOnline ? Response.json({ status: "connected" }) : Response.json({ status: "disconnected" });
    if (url.pathname === "/rest/v1/whatsapp_sessions") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/record_gateway_health_check") {
      failureCount += 1;
      return Response.json({ status: "disconnected", failure_count: failureCount,
        active_incident_id: failureCount >= 2 ? "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" : null });
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && init.method === "POST") {
      const row = JSON.parse(init.body);
      if (!deliveries.some((item) => item.incident_id === row.incident_id && item.recipient_email === row.recipient_email)) {
        deliveries.push({ ...row, id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(deliveries.length + 1).padStart(12, "0")}`, status: "pending", attempts: 0 });
      }
      return new Response(null, { status: 201 });
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && (!init.method || init.method === "GET")) {
      return Response.json(deliveries.filter((item) => item.status !== "sent"));
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && init.method === "PATCH") {
      const delivery = deliveries.find((item) => item.id === url.searchParams.get("id")?.slice(3));
      Object.assign(delivery, JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (url.hostname === "script.google.com") {
      sent.push(JSON.parse(init.body));
      return Response.json({ ok: true });
    }
    throw new Error(`Unexpected request: ${init.method ?? "GET"} ${url}`);
  };

  await monitorGatewayHealth(env);
  await monitorGatewayHealth(env);
  assert.deepEqual(sent.map((message) => message.to), ["digimartrix26@gmail.com", "trainer@gym.test"]);
  assert.ok(sent.every((message) => message.secret === "test-shared-secret"));
  assert.ok(sent.every((message) => message.key.startsWith("gateway-health-")));

  gatewayOnline = true;
  await monitorGatewayHealth(env);
  assert.equal(sent.length, 2);
});

test("signed Apps Script mailer takes precedence during secret rotation", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  const env = {
    SUPABASE_URL: "https://gymos.test", SUPABASE_SERVICE_ROLE_KEY: "test-key",
    WHATSAPP_GATEWAY_URL: "https://gym-gateway.test", WHATSAPP_PROVIDER: "self_hosted",
    GYMOS_MAIL_SCRIPT_URL: "https://script.google.com/macros/s/legacy/exec", GYMOS_MAIL_SECRET: "legacy-secret",
    HEALTH_MAIL_SCRIPT_URL: "https://script.google.com/macros/s/signed/exec", HEALTH_MAIL_SECRET: "rotated-test-secret",
  };
  const deliveries = [];
  const sent = [];
  let failureCount = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname === "/auth/v1/admin/users") return Response.json({ users: [] });
    if (url.hostname === "gym-gateway.test") return Response.json({ status: "disconnected" });
    if (url.pathname === "/rest/v1/whatsapp_sessions") return Response.json([]);
    if (url.pathname === "/rest/v1/rpc/record_gateway_health_check") {
      failureCount += 1;
      return Response.json({ status: "disconnected", failure_count: failureCount,
        active_incident_id: failureCount >= 2 ? "dddddddd-dddd-4ddd-8ddd-dddddddddddd" : null });
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && init.method === "POST") {
      const row = JSON.parse(init.body);
      deliveries.push({ ...row, id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", status: "pending", attempts: 0 });
      return new Response(null, { status: 201 });
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && (!init.method || init.method === "GET")) {
      return Response.json(deliveries.filter((delivery) => delivery.status !== "sent"));
    }
    if (url.pathname === "/rest/v1/gateway_health_alert_deliveries" && init.method === "PATCH") {
      Object.assign(deliveries[0], JSON.parse(init.body));
      return new Response(null, { status: 204 });
    }
    if (url.hostname === "script.google.com") {
      sent.push({ url: url.href, body: JSON.parse(init.body) });
      return Response.json({ ok: true });
    }
    throw new Error(`Unexpected request: ${init.method ?? "GET"} ${url}`);
  };

  await monitorGatewayHealth(env);
  await monitorGatewayHealth(env);
  assert.equal(sent.length, 1);
  assert.match(sent[0].url, /\/signed\/exec$/);
  assert.equal(typeof sent[0].body.payload, "string");
  assert.equal(sent[0].body.signature,
    createHmac("sha256", env.HEALTH_MAIL_SECRET).update(sent[0].body.payload).digest("hex"));
  assert.equal(sent[0].body.secret, undefined);
});
