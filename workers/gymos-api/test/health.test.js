import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "../src/index.js";

test("public health endpoints accept HEAD without a response body", async () => {
  for (const path of ["/health", "/api/health"]) {
    const response = await worker.fetch(new Request(`https://gymos.test${path}`, { method: "HEAD" }), {}, {});
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "");
  }
});
