import { resolveIncomingSender } from "./incoming-sender.js";

export function prepareIncomingPaymentClaim(envelope, now = new Date()) {
  const key = envelope?.key;
  if (key?.fromMe) return null;
  const senderJid = typeof key?.remoteJid === "string" ? key.remoteJid : "";
  if (!/^\d{1,20}(?::\d{1,5})?@(s\.whatsapp\.net|lid)$/.test(senderJid)) return null;
  const messageId = typeof key?.id === "string" ? key.id : "";
  if (!messageId || messageId.length > 128 || /[\x00-\x20]/.test(messageId)) return null;
  const message = extractIncomingText(envelope?.message);
  if (!message || message.length > 800 || !looksLikePaymentClaim(message)) return null;

  const timestamp = envelope?.messageTimestamp;
  const seconds = typeof timestamp?.toNumber === "function" ? timestamp.toNumber() : Number(timestamp);
  const received = new Date(seconds * 1_000);
  const receivedAt = seconds > 0 && Number.isFinite(received.getTime()) ? received.toISOString() : now.toISOString();
  return {
    providerMessageId: `${senderJid.replace(/:\d+@/, "@")}:${messageId}`,
    senderJid,
    senderAlternateJid: typeof key.remoteJidAlt === "string" ? key.remoteJidAlt : undefined,
    messageId,
    message,
    receivedAt,
  };
}

export async function dispatchInboundClaims({ store, webhookUrl, token, lidMapping, isCurrent = () => true, fetchImpl = fetch, logger = {} }) {
  for (const item of store.listPendingInbound(20)) {
    if (!isCurrent()) return;
    try {
      let payload = item.payload;
      // Existing queue records already contain a verified phone. New records keep
      // the envelope until its LID can be mapped, including across restarts.
      if (!/^\d{10,15}$/.test(payload.senderPhone ?? "")) {
        const sender = await resolveIncomingSender({
          remoteJid: payload.senderJid, remoteJidAlt: payload.senderAlternateJid,
        }, lidMapping);
        if (!isCurrent()) return;
        if (!sender) {
          store.markInboundFailed(item.providerMessageId, "SENDER_MAPPING_PENDING");
          logger.warn?.({ event: "payment_claim_sender_pending" }, "Incoming payment claim is waiting for a verified phone mapping");
          continue;
        }
        payload = {
          providerMessageId: `${sender.jid}:${payload.messageId}`,
          senderPhone: sender.phone,
          message: payload.message,
          receivedAt: payload.receivedAt,
        };
      }
      const response = await fetchImpl(webhookUrl, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10_000),
      });
      if (!isCurrent()) return;
      if (response.ok) store.markInboundDelivered(item.providerMessageId);
      else {
        store.markInboundFailed(item.providerMessageId, `HTTP_${response.status}`);
        logger.warn?.({ event: "payment_claim_webhook_rejected", status: response.status }, "Incoming payment claim will retry");
      }
    } catch (error) {
      if (!isCurrent()) return;
      const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : "INBOUND_DELIVERY_UNAVAILABLE";
      store.markInboundFailed(item.providerMessageId, code);
      logger.warn?.({ event: "payment_claim_webhook_unavailable", code }, "Incoming payment claim will retry");
    }
  }
}

function looksLikePaymentClaim(message) {
  if (/^FW\s+(?:LINK|DUE|PAID)\b/i.test(message)) return true;
  const normalized = message.toLocaleLowerCase("ta-IN");
  return /\b(paid|payment\s+(?:done|sent|complete|completed)|i\s+(?:have\s+)?paid|amount\s+sent|upi\s+sent)\b/.test(normalized) ||
    /(பணம்\s*(?:கட்டினேன்|செலுத்தினேன்|அனுப்பிட்டேன்|அனுப்பினேன்)|பே\s*பண்ணிட்டேன்)/.test(normalized);
}

function extractIncomingText(message) {
  let content = message;
  for (let depth = 0; depth < 4 && content; depth += 1) {
    const wrapper = content.ephemeralMessage ?? content.viewOnceMessage ?? content.viewOnceMessageV2 ?? content.documentWithCaptionMessage;
    if (!wrapper?.message) break;
    content = wrapper.message;
  }
  const text = content?.conversation ?? content?.extendedTextMessage?.text ?? content?.imageMessage?.caption ??
    content?.videoMessage?.caption ?? content?.documentMessage?.caption ??
    content?.buttonsResponseMessage?.selectedButtonId ?? content?.templateButtonReplyMessage?.selectedId;
  return typeof text === "string" ? text.trim() : "";
}
