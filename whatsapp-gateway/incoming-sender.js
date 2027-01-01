export async function resolveIncomingSender(key, lidMapping) {
  if (key?.fromMe) return null;
  const remoteJid = typeof key?.remoteJid === "string" ? key.remoteJid : "";
  let phoneJid = remoteJid;
  if (remoteJid.endsWith("@lid")) {
    phoneJid = typeof key.remoteJidAlt === "string" ? key.remoteJidAlt : "";
    if (!phoneJid.endsWith("@s.whatsapp.net")) {
      phoneJid = await lidMapping?.getPNForLID(remoteJid);
    }
  }
  if (typeof phoneJid !== "string") return null;
  const match = phoneJid.match(/^(\d{10,15})(?::\d+)?@s\.whatsapp\.net$/);
  return match ? { phone: match[1], jid: match[1] + "@s.whatsapp.net" } : null;
}
