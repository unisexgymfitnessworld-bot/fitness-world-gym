import test from "node:test";
import assert from "node:assert/strict";
import { workspaceOwnerId } from "../src/index.js";

test("trainer data scope resolves to the linked gym owner while preserving login identity", () => {
  const authenticatedUser = {
    id: "22222222-2222-4222-8222-222222222222",
    workspaceOwnerId: "11111111-1111-4111-8111-111111111111",
  };

  assert.equal(workspaceOwnerId(authenticatedUser), "11111111-1111-4111-8111-111111111111");
  assert.equal(authenticatedUser.id, "22222222-2222-4222-8222-222222222222");
});

test("trainer data scope falls back to that login when no workspace mapping exists", () => {
  assert.equal(workspaceOwnerId({ id: "22222222-2222-4222-8222-222222222222" }), "22222222-2222-4222-8222-222222222222");
});
