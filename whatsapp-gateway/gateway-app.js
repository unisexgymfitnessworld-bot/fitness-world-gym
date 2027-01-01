import { timingSafeEqual } from "node:crypto";
import express from "express";
import QRCode from "qrcode";
import { validateReceiptDocument } from "./receipt-pdf.js";

const CACHE_BYPASS_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
};
const DELIVERY_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function constantTimeTokenMatches(providedToken, expectedToken) {
  if (typeof providedToken !== "string" || typeof expectedToken !== "string") return false;
  const provided = Buffer.from(providedToken, "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (expected.length < 32 || provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

export function parseSendPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Request body must include a phone number and message" };
  }

  const rawPhone = typeof body.to === "string" ? body.to : "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  const phone = rawPhone.replace(/\D/g, "");

  if (!/^\d{10,15}$/.test(phone)) {
    return { error: "Phone number must contain 10 to 15 digits" };
  }
  if (!message || message.length > 4096) {
    return { error: "Message must contain 1 to 4096 characters" };
  }
  if (body.idempotencyKey !== undefined &&
      (typeof body.idempotencyKey !== "string" || !DELIVERY_ID_RE.test(body.idempotencyKey))) {
    return { error: "Idempotency key must be a valid delivery ID" };
  }
  const receipt = body.receipt === undefined ? undefined : validateReceiptDocument(body.receipt);
  if (body.receipt !== undefined && (!receipt || !body.idempotencyKey)) {
    return { error: "A PDF receipt needs valid receipt fields and a delivery ID" };
  }

  return {
    jid: `${phone}@s.whatsapp.net`,
    message,
    ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
    ...(receipt ? { receipt } : {}),
  };
}

export function createGatewayApp({ token, snapshot, getQr, sendMessage, resetSession, deliveryStore, logger = console }) {
  if (typeof token !== "string" || token.length < 32) {
    throw new Error("GATEWAY_TOKEN must contain at least 32 characters");
  }

  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "16kb", strict: true }));

  const getSafeSnapshot = () => {
    try {
      const current = snapshot();
      const status = ["connecting", "qr_ready", "connected", "disconnected"].includes(current?.status)
        ? current.status
        : "disconnected";
      const pendingInboundClaims = Number.isInteger(current?.pendingInboundClaims) && current.pendingInboundClaims >= 0
        ? Math.min(current.pendingInboundClaims, 1_000_000)
        : 0;
      const metric = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
      return { status, qrReady: current?.qrReady === true, pendingInboundClaims,
        uptimeSeconds: metric(current?.uptimeSeconds), memoryRssMb: metric(current?.memoryRssMb),
        diskTotalMb: metric(current?.diskTotalMb), diskFreeMb: metric(current?.diskFreeMb) };
    } catch {
      return { status: "disconnected", qrReady: false };
    }
  };

  function requireToken(req, res, next) {
    const authorization = req.get("authorization") ?? "";
    const bearer = authorization.match(/^Bearer (.+)$/i)?.[1];
    const alternate = req.get("x-gateway-token");
    const candidate = bearer ?? alternate;
    if (!constantTimeTokenMatches(candidate, token)) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }
    return next();
  }

  app.get("/", (_req, res) => {
    res.set(CACHE_BYPASS_HEADERS).type("text/plain").send("Fitness World WhatsApp gateway. Use the signed-in GymOS workspace.");
  });

  app.get("/healthz", (_req, res) => {
    res.set(CACHE_BYPASS_HEADERS).status(200).json({ success: true, status: "ok" });
  });

  app.get("/readyz", (_req, res) => {
    const current = getSafeSnapshot();
    const ready = current.status === "connected";
    return res.set(CACHE_BYPASS_HEADERS).status(ready ? 200 : 503).json({
      success: ready,
      status: current.status,
    });
  });

  app.get("/status", requireToken, (_req, res) => {
    const current = getSafeSnapshot();
    return res.set(CACHE_BYPASS_HEADERS).json({
      success: true,
      status: current.status,
      qrReady: current.qrReady,
      pendingInboundClaims: current.pendingInboundClaims,
      uptimeSeconds: current.uptimeSeconds,
      memoryRssMb: current.memoryRssMb,
      diskTotalMb: current.diskTotalMb,
      diskFreeMb: current.diskFreeMb,
    });
  });

  app.get("/qr", requireToken, async (_req, res) => {
    res.set(CACHE_BYPASS_HEADERS);
    if (!getSafeSnapshot().qrReady) {
      return res.status(409).json({ success: false, error: "QR code is not ready" });
    }
    try {
      const qrData = await getQr();
      if (typeof qrData !== "string" || !qrData) {
        return res.status(409).json({ success: false, error: "QR code is not ready" });
      }
      const qrImage = await QRCode.toDataURL(qrData, { errorCorrectionLevel: "M", margin: 2, width: 320 });
      return res.json({ success: true, qrImage });
    } catch {
      return res.status(500).json({ success: false, error: "Unable to render the pairing code" });
    }
  });

  app.post("/reset", requireToken, async (_req, res) => {
    try {
      await resetSession();
      return res.json({ success: true, message: "Gateway reset. Scan the new QR code from GymOS." });
    } catch (error) {
      const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code)
        ? error.code
        : "GATEWAY_RESET_FAILED";
      logger.error?.({ event: "gateway_reset_failed", code }, "WhatsApp gateway reset failed");
      return res.status(error?.code === "RESET_IN_PROGRESS" ? 409 : 500).json({
        success: false,
        code,
        error: "WhatsApp gateway could not be reset",
      });
    }
  });

  app.post(["/send", "/send-receipt"], requireToken, async (req, res) => {
    const parsed = parseSendPayload(req.body);
    if (parsed.error) {
      return res.status(400).json({ success: false, error: parsed.error });
    }
    if (req.path === "/send-receipt" && !parsed.receipt) {
      return res.status(400).json({ success: false, error: "Receipt details are required" });
    }

    if (getSafeSnapshot().status !== "connected") {
      return res.status(503).json({
        success: false,
        code: "WHATSAPP_GATEWAY_NOT_CONNECTED",
        retryable: true,
        error: "WhatsApp gateway is not connected. Please scan the QR code first.",
      });
    }

    const idempotencyKey = parsed.idempotencyKey;
    if (idempotencyKey) {
      const activeDeliveryStore = typeof deliveryStore === "function" ? deliveryStore() : deliveryStore;
      if (!activeDeliveryStore) {
        return res.status(503).json({
          success: false,
          code: "WHATSAPP_DELIVERY_DEDUPE_UNAVAILABLE",
          retryable: true,
          error: "Safe reminder delivery is temporarily unavailable",
        });
      }
      try {
        const contentKey = parsed.receipt ? JSON.stringify([parsed.message, parsed.receipt]) : parsed.message;
        const prior = activeDeliveryStore.begin(idempotencyKey, parsed.jid, contentKey);
        if (prior.state === "conflict") {
          return res.status(409).json({ success: false, code: "IDEMPOTENCY_KEY_REUSED", error: "Delivery key was already used for a different message" });
        }
        if (prior.state === "sent") {
          return res.json({ success: true, messageId: prior.messageId });
        }
        if (prior.state === "unknown") {
          return res.status(503).json({
            success: false,
            code: "WHATSAPP_DELIVERY_RESULT_UNKNOWN",
            retryable: false,
            error: "The gateway cannot confirm whether WhatsApp accepted this message",
          });
        }
        if (prior.state === "sending") {
          return res.status(503).json({
            success: false,
            code: "WHATSAPP_DELIVERY_PENDING",
            retryable: true,
            error: "The original delivery is still being processed",
          });
        }

        try {
          const result = await sendMessage(parsed.jid, parsed.message, parsed.receipt);
          const messageId = result?.key?.id ?? null;
          if (parsed.receipt && !messageId) throw new Error("RECEIPT_PROVIDER_ID_MISSING");
          if (!activeDeliveryStore.markSent(idempotencyKey, messageId)) {
            throw new Error("DELIVERY_RESULT_COULD_NOT_BE_SAVED");
          }
          return res.json({ success: true, messageId });
        } catch (error) {
          activeDeliveryStore.markUnknown(idempotencyKey);
          logger.error?.({ event: "idempotent_whatsapp_delivery_unknown", code: "DELIVERY_RESULT_UNKNOWN" }, "WhatsApp delivery result could not be confirmed");
          return res.status(503).json({
            success: false,
            code: "WHATSAPP_DELIVERY_RESULT_UNKNOWN",
            retryable: false,
            error: "The gateway cannot confirm whether WhatsApp accepted this message",
          });
        }
      } catch (error) {
        logger.error?.({ event: "whatsapp_delivery_dedupe_failed", code: "DELIVERY_DEDUPE_UNAVAILABLE" }, "Safe reminder delivery could not be checked");
        return res.status(503).json({
          success: false,
          code: "WHATSAPP_DELIVERY_DEDUPE_UNAVAILABLE",
          retryable: true,
          error: "Safe reminder delivery is temporarily unavailable",
        });
      }
    }

    try {
      const result = await sendMessage(parsed.jid, parsed.message);
      return res.json({ success: true, messageId: result?.key?.id ?? null });
    } catch (error) {
      const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code)
        ? error.code
        : "WHATSAPP_SEND_FAILED";
      logger.error?.({ event: "whatsapp_send_failed", code }, "WhatsApp message send failed");
      return res.status(502).json({
        success: false,
        code,
        retryable: true,
        error: "WhatsApp message could not be sent",
      });
    }
  });

  app.use((error, _req, res, _next) => {
    if (error?.type === "entity.too.large") {
      return res.status(413).json({ success: false, error: "Request body is too large" });
    }
    if (error instanceof SyntaxError && error.status === 400 && Object.hasOwn(error, "body")) {
      return res.status(400).json({ success: false, error: "Request body must be valid JSON" });
    }
    logger.error?.({ event: "gateway_request_failed" }, "WhatsApp gateway request failed");
    return res.status(500).json({ success: false, error: "Gateway request failed" });
  });

  return app;
}
