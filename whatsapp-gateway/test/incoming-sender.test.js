import assert from "node:assert/strict";
import test from "node:test";
import { resolveIncomingSender } from "../incoming-sender.js";

test("resolves a direct LID through the saved phone mapping when no alternate is supplied", async () => {
  const mappings = { async getPNForLID(jid) {
    assert.equal(jid, "123456789012345@lid");
    return "918940997955@s.whatsapp.net";
  } };
  assert.deepEqual(await resolveIncomingSender({ remoteJid: "123456789012345@lid" }, mappings),
    { phone: "918940997955", jid: "918940997955@s.whatsapp.net" });
});

test("direct and alternate phone JIDs normalize device suffixes consistently", async () => {
  const result = { phone: "918940997955", jid: "918940997955@s.whatsapp.net" };
  assert.deepEqual(await resolveIncomingSender({ remoteJid: "918940997955:4@s.whatsapp.net" }), result);
  assert.deepEqual(await resolveIncomingSender({
    remoteJid: "123456789012345@lid", remoteJidAlt: "918940997955@s.whatsapp.net",
  }, { getPNForLID() { throw new Error("Unexpected lookup"); } }), result);
});

test("opaque IDs, groups, malformed phone identifiers and outgoing messages stay unassigned", async () => {
  for (const key of [
    { remoteJid: "123456789012345@lid" },
    { remoteJid: "1234567890@g.us", remoteJidAlt: "918940997955@s.whatsapp.net" },
    { remoteJid: "abc918940997955@s.whatsapp.net" },
    { remoteJid: "918940997955@s.whatsapp.net", fromMe: true },
  ]) assert.equal(await resolveIncomingSender(key), null);
});
