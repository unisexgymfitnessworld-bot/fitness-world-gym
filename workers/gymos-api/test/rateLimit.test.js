import assert from "node:assert/strict";
import test from "node:test";
import worker, { applyRateLimit, assertAccountCapacity, RateLimitDurableObject, validatePaymentReceiptInput } from "../src/index.js";

function makeContext() {
  const entries = new Map();
  const alarms = [];
  return {
    entries,
    alarms,
    storage: {
      kv: {
        get: (key) => entries.get(key),
        put: (key, value) => entries.set(key, value),
        delete: (key) => entries.delete(key),
      },
      setAlarm: async (time) => alarms.push(time),
    },
  };
}

function checkRequest(windowMs = 60_000, maxRequests = 3) {
  return new Request("https://rate-limit.internal/check", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ windowMs, maxRequests }),
  });
}

test("Durable Object enforces a shared fixed window and clears the bucket on its alarm", async () => {
  const ctx = makeContext();
  const limiter = new RateLimitDurableObject(ctx);

  const decisions = await Promise.all(Array.from({ length: 12 }, () => limiter.fetch(checkRequest(60_000, 3))));
  const payloads = await Promise.all(decisions.map((response) => response.json()));
  assert.equal(payloads.filter((payload) => payload.allowed).length, 3);
  assert.equal(payloads.filter((payload) => payload.allowed === false).length, 9);
  assert.ok(ctx.alarms.length >= 1);

  limiter.alarm();
  assert.equal(ctx.entries.has("bucket"), false);
  const afterReset = await limiter.fetch(checkRequest(60_000, 3));
  assert.equal((await afterReset.json()).allowed, true);
});

test("Durable Object rejects malformed or unsafe policies", async () => {
  const limiter = new RateLimitDurableObject(makeContext());
  const invalid = await limiter.fetch(checkRequest(100, 3));
  assert.equal(invalid.status, 400);
  const missingRoute = await limiter.fetch(new Request("https://rate-limit.internal/other", { method: "POST" }));
  assert.equal(missingRoute.status, 404);
});

test("Worker derives a hashed limiter key and fails closed when the binding is unavailable", async () => {
  let objectName = "";
  const env = {
    RATE_LIMITER: {
      idFromName: (name) => {
        objectName = name;
        return name;
      },
      get: () => ({ fetch: async () => Response.json({ allowed: false, retryAfterSeconds: 45 }) }),
    },
  };
  const request = new Request("https://gymos.example/api/auth/login", { headers: { "cf-connecting-ip": "203.0.113.10" } });
  await assert.rejects(
    applyRateLimit(request, env, "login", 900_000, 10),
    (error) => error.status === 429 && error.retryAfterSeconds === 45,
  );
  assert.match(objectName, /^[0-9a-f]{64}$/);
  assert.equal(objectName.includes("203.0.113.10"), false);

  await assert.rejects(
    applyRateLimit(request, {}, "login", 900_000, 10),
    (error) => error.status === 503 && error.code === "RATE_LIMITER_UNAVAILABLE",
  );
});

test("Worker returns retry guidance to clients when a request is throttled", async () => {
  const request = new Request("https://gymos.example/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.10", Origin: "http://localhost:5173" },
    body: "{}",
  });
  const response = await worker.fetch(request, {
    RATE_LIMITER: {
      idFromName: (name) => name,
      get: () => ({ fetch: async () => Response.json({ allowed: false, retryAfterSeconds: 45 }) }),
    },
  });

  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "45");
  assert.match(response.headers.get("Access-Control-Expose-Headers"), /Retry-After/);
});

test("payment collection requires a stable UUID idempotency key", () => {
  const input = {
    paidOn: "2026-12-18",
    amount: 500,
    method: "UPI",
    idempotencyKey: "e281d6c0-dc2b-4d5c-977a-67f9c846b46d",
  };
  assert.equal(validatePaymentReceiptInput(input).idempotencyKey, input.idempotencyKey);
  assert.throws(
    () => validatePaymentReceiptInput({ ...input, idempotencyKey: undefined }),
    (error) => error.code === "INVALID_PAYMENT_REQUEST_KEY",
  );
});

test("account provisioning allows a third trainer and rejects a fourth", () => {
  const accounts = [
    { id: "developer-1", role: "developer" },
    { id: "owner-1", role: "trainer" },
    { id: "owner-2", role: "trainer" },
  ];

  assert.throws(() => assertAccountCapacity(accounts, "developer"), (error) => error.status === 409 && error.code === "ACCOUNT_LIMIT_REACHED");
  assert.doesNotThrow(() => assertAccountCapacity(accounts, "trainer"));
  const full = [...accounts, { id: "owner-3", role: "trainer" }];
  assert.throws(() => assertAccountCapacity(full, "trainer"), (error) => error.status === 409 && error.code === "ACCOUNT_LIMIT_REACHED");
  assert.doesNotThrow(() => assertAccountCapacity(full, "trainer", "owner-2"));
});
