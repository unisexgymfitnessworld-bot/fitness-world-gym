import makeWASocket, {
  Browsers,
  fetchLatestWaWebVersion,
} from "@whiskeysockets/baileys";
import { Boom } from "@hapi/boom";
import fs from "node:fs";
import path from "node:path";
import pino from "pino";
import { createGatewayApp } from "./gateway-app.js";
import { clearPersistentAuthState, openPersistentAuthState } from "./auth-state.js";
import { connectionRecovery } from "./connection-recovery.js";
import { openDeliveryStore } from "./delivery-store.js";
import { prepareIncomingPaymentClaim, dispatchInboundClaims } from "./inbound-claims.js";
import { renderReceiptPdf } from "./receipt-pdf.js";

process.umask(0o077);

const PORT = Number.parseInt(process.env.PORT ?? "8000", 10);
const GATEWAY_TOKEN = process.env.GATEWAY_TOKEN ?? "";
const PAYMENT_CLAIM_WEBHOOK_URL = process.env.GYMOS_PAYMENT_CLAIM_WEBHOOK_URL ?? "";
const AUTH_DB_PATH = path.resolve(process.env.AUTH_DB_PATH ?? path.join(import.meta.dirname, "data", "auth.sqlite"));
const DELIVERY_DB_PATH = path.resolve(process.env.DELIVERY_DB_PATH ?? AUTH_DB_PATH);
const LEGACY_AUTH_DIR = path.resolve(process.env.LEGACY_AUTH_DIR ?? path.join(import.meta.dirname, "auth_info"));
const LOG_LEVEL = process.env.LOG_LEVEL ?? "info";

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  throw new Error("PORT must be a valid TCP port");
}
if (GATEWAY_TOKEN.length < 32) {
  throw new Error("GATEWAY_TOKEN must contain at least 32 characters");
}
if (PAYMENT_CLAIM_WEBHOOK_URL) {
  let webhookUrl;
  try {
    webhookUrl = new URL(PAYMENT_CLAIM_WEBHOOK_URL);
  } catch {
    throw new Error("GYMOS_PAYMENT_CLAIM_WEBHOOK_URL must be a valid HTTPS URL");
  }
  if (webhookUrl.protocol !== "https:") {
    throw new Error("GYMOS_PAYMENT_CLAIM_WEBHOOK_URL must use HTTPS");
  }
}

const logger = pino({
  level: LOG_LEVEL,
  redact: {
    paths: ["authorization", "token", "qr", "creds", "phone", "to", "message"],
    censor: "[REDACTED]",
  },
});
const baileysLogger = pino({ level: "silent" });

let sock = null;
let authState = null;
let qrCodeData = null;
let connectionStatus = "connecting";
let reconnectTimer = null;
let startPromise = null;
let reconnectAttempt = 0;
let resetInProgress = false;
let shuttingDown = false;
let deliveryStore = null;
let inboundDispatchTimer = null;
let inboundDispatchPromise = null;

const app = createGatewayApp({
  token: GATEWAY_TOKEN,
  snapshot: () => ({
    status: connectionStatus,
    qrReady: Boolean(qrCodeData),
    pendingInboundClaims: deliveryStore?.pendingInboundCount() ?? 0,
    uptimeSeconds: Math.floor(process.uptime()),
    memoryRssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
    ...(() => {
      try {
        const volume = fs.statfsSync(path.dirname(AUTH_DB_PATH));
        return {
          diskTotalMb: Math.round(volume.blocks * volume.bsize / 1024 / 1024),
          diskFreeMb: Math.round(volume.bavail * volume.bsize / 1024 / 1024),
        };
      } catch { return {}; }
    })(),
  }),
  getQr: () => qrCodeData,
  sendMessage: async (jid, message, receipt) => {
    if (!sock || connectionStatus !== "connected") {
      const error = new Error("Gateway is disconnected");
      error.code = "WHATSAPP_GATEWAY_NOT_CONNECTED";
      throw error;
    }
    if (!receipt) return sock.sendMessage(jid, { text: message });
    const file = await renderReceiptPdf(receipt);
    return sock.sendMessage(jid, {
      document: file, mimetype: "application/pdf", caption: message,
      fileName: `Fitness-World-${receipt.receiptNo.replace(/\//g, "-")}.pdf`,
    });
  },
  resetSession: resetWhatsAppSession,
  deliveryStore: () => deliveryStore,
  logger,
});

async function startWhatsApp() {
  if (shuttingDown || resetInProgress || sock) return;
  if (startPromise) return startPromise;

  startPromise = startWhatsAppInternal()
    .catch((error) => {
      connectionStatus = "disconnected";
      qrCodeData = null;
      logger.warn({ event: "whatsapp_gateway_start_failed", code: safeErrorCode(error) }, "WhatsApp gateway startup failed");
      closeAuthState();
      scheduleReconnect();
    })
    .finally(() => {
      startPromise = null;
    });

  return startPromise;
}

async function startWhatsAppInternal() {
  connectionStatus = "connecting";
  qrCodeData = null;

  const nextAuthState = await openPersistentAuthState({
    dbPath: AUTH_DB_PATH,
    legacyAuthDir: LEGACY_AUTH_DIR,
    logger,
  });
  if (shuttingDown || resetInProgress) {
    nextAuthState.close();
    return;
  }
  authState = nextAuthState;
  if (!deliveryStore) deliveryStore = openDeliveryStore(DELIVERY_DB_PATH);
  ensureInboundDispatcherStarted();

  let version;
  try {
    const latest = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(5_000) });
    version = latest.version;
    if (latest.error) {
      logger.warn({ event: "whatsapp_web_version_fetch_failed" }, "Using the bundled WhatsApp Web version");
    }
  } catch {
    logger.warn({ event: "whatsapp_web_version_fetch_failed" }, "Using the bundled WhatsApp Web version");
  }

  if (shuttingDown || resetInProgress || authState !== nextAuthState) {
    nextAuthState.close();
    return;
  }

  const socket = makeWASocket({
    auth: nextAuthState.state,
    printQRInTerminal: false,
    browser: Browsers.macOS("Chrome"),
    logger: baileysLogger,
    version,
  });
  sock = socket;

  socket.ev.on("creds.update", () => {
    if (sock !== socket) return;
    void nextAuthState.saveCreds().catch((error) => {
      logger.error({ event: "whatsapp_auth_save_failed", code: safeErrorCode(error) }, "WhatsApp credentials could not be saved");
    });
  });
  socket.ev.on("connection.update", (update) => {
    void handleConnectionUpdate(socket, update);
  });
  socket.ev.on("messages.upsert", ({ messages }) => {
    for (const message of Array.isArray(messages) ? messages : []) {
      void queueIncomingPaymentMessage(socket, message).catch((error) => {
        logger.error({ event: "payment_claim_processing_failed", code: safeErrorCode(error) }, "Incoming payment claim could not be processed");
      });
    }
  });
  socket.ev.on("lid-mapping.update", () => {
    if (sock !== socket || shuttingDown) return;
    deliveryStore?.wakeUnresolvedInbound();
    void dispatchPendingInboundClaims();
  });
}

function ensureInboundDispatcherStarted() {
  if (inboundDispatchTimer) return;
  inboundDispatchTimer = setInterval(() => void dispatchPendingInboundClaims(), 15_000);
  inboundDispatchTimer.unref?.();
  void dispatchPendingInboundClaims();
}

async function queueIncomingPaymentMessage(socket, envelope) {
  if (sock !== socket || shuttingDown || !PAYMENT_CLAIM_WEBHOOK_URL) return;
  const payload = prepareIncomingPaymentClaim(envelope);
  if (!payload) return;
  const queued = deliveryStore?.enqueueInbound(payload.providerMessageId, payload);
  if (queued) void dispatchPendingInboundClaims();
}

async function dispatchPendingInboundClaims() {
  const activeStore = deliveryStore;
  if (inboundDispatchPromise || !activeStore || !PAYMENT_CLAIM_WEBHOOK_URL || shuttingDown) return inboundDispatchPromise;
  inboundDispatchPromise = dispatchInboundClaims({
    store: activeStore,
    webhookUrl: PAYMENT_CLAIM_WEBHOOK_URL,
    token: GATEWAY_TOKEN,
    lidMapping: sock?.signalRepository?.lidMapping,
    isCurrent: () => deliveryStore === activeStore && !shuttingDown,
    logger,
  }).finally(() => {
    inboundDispatchPromise = null;
  });
  return inboundDispatchPromise;
}

async function handleConnectionUpdate(socket, update) {
  if (sock !== socket || shuttingDown) return;

  if (update.qr) {
    connectionStatus = "qr_ready";
    qrCodeData = update.qr;
    logger.info({ event: "whatsapp_pairing_qr_ready" }, "WhatsApp pairing code is ready in GymOS");
  }

  if (update.connection === "open") {
    connectionStatus = "connected";
    qrCodeData = null;
    reconnectAttempt = 0;
    clearReconnectTimer();
    deliveryStore?.wakeUnresolvedInbound();
    void dispatchPendingInboundClaims();
    logger.info({ event: "whatsapp_connected" }, "WhatsApp gateway connected");
    return;
  }

  if (update.connection !== "close") return;

  const statusCode = getDisconnectCode(update.lastDisconnect?.error);
  const recovery = connectionRecovery(statusCode);
  sock = null;
  connectionStatus = "disconnected";
  qrCodeData = null;
  closeAuthState();

  if (recovery === "pause") {
    logger.warn({ event: "whatsapp_reconnect_paused", statusCode }, "WhatsApp requires operator review before reconnecting");
    return;
  }

  if (recovery === "pair") {
    logger.warn({ event: "whatsapp_session_invalid", statusCode }, "WhatsApp session needs to be paired again");
    try {
      clearPersistentAuthState({ dbPath: AUTH_DB_PATH, legacyAuthDir: LEGACY_AUTH_DIR });
    } catch (error) {
      logger.error({ event: "whatsapp_session_clear_failed", code: safeErrorCode(error) }, "Could not clear invalid WhatsApp session");
      return;
    }
    reconnectAttempt = 0;
    scheduleReconnect(3_000);
    return;
  }

  if (recovery === "restart") {
    scheduleReconnect(1_000);
    return;
  }

  logger.warn({ event: "whatsapp_disconnected", statusCode: statusCode ?? "unknown" }, "WhatsApp connection closed; reconnect scheduled");
  scheduleReconnect();
}

async function resetWhatsAppSession() {
  if (resetInProgress) {
    const error = new Error("A WhatsApp reset is already in progress");
    error.code = "RESET_IN_PROGRESS";
    throw error;
  }

  resetInProgress = true;
  clearReconnectTimer();
  connectionStatus = "connecting";
  qrCodeData = null;

  try {
    const currentSocket = sock;
    sock = null;
    if (currentSocket) {
      try {
        currentSocket.ev.removeAllListeners();
        currentSocket.end(undefined);
      } catch {}
    }

    const currentAuthState = authState;
    authState = null;
    clearPersistentAuthState({
      authState: currentAuthState,
      dbPath: AUTH_DB_PATH,
      legacyAuthDir: LEGACY_AUTH_DIR,
    });
    reconnectAttempt = 0;
  } catch (error) {
    connectionStatus = "disconnected";
    throw error;
  } finally {
    resetInProgress = false;
  }

  scheduleReconnect(1_000);
}

function getDisconnectCode(error) {
  if (error instanceof Boom) return error.output?.statusCode;
  return error?.output?.statusCode ?? error?.statusCode;
}

function scheduleReconnect(explicitDelay) {
  if (shuttingDown || resetInProgress || reconnectTimer) return;
  const delay = explicitDelay ?? Math.min(60_000, 1_000 * (2 ** Math.min(reconnectAttempt, 6))) + Math.floor(Math.random() * 500);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void startWhatsApp();
  }, delay);
  reconnectTimer.unref?.();
}

function clearReconnectTimer() {
  if (!reconnectTimer) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
}

function closeAuthState() {
  const currentAuthState = authState;
  authState = null;
  try {
    currentAuthState?.close();
  } catch (error) {
    logger.warn({ event: "whatsapp_auth_store_close_failed", code: safeErrorCode(error) }, "WhatsApp auth store did not close cleanly");
  }
}

function safeErrorCode(error) {
  return typeof error?.code === "string" && /^[A-Z0-9_]{1,64}$/.test(error.code)
    ? error.code
    : "INTERNAL_ERROR";
}

const server = app.listen(PORT, "0.0.0.0", () => {
  logger.info({ event: "whatsapp_gateway_listening", port: PORT }, "WhatsApp gateway listening");
});

void startWhatsApp();

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  clearReconnectTimer();
  connectionStatus = "disconnected";
  qrCodeData = null;

  const currentSocket = sock;
  sock = null;
  if (currentSocket) {
    try {
      currentSocket.ev.removeAllListeners();
      currentSocket.end(undefined);
    } catch {}
  }
  closeAuthState();

  const forceExit = setTimeout(() => process.exit(1), 10_000);
  forceExit.unref?.();
  server.close(() => {
    closeDeliveryStore();
    clearTimeout(forceExit);
    logger.info({ event: "whatsapp_gateway_stopped", signal }, "WhatsApp gateway stopped");
  });
}

process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));

function closeDeliveryStore() {
  if (!deliveryStore) return;
  try {
    deliveryStore.close();
  } catch (error) {
    logger.warn({ event: "whatsapp_delivery_store_close_failed", code: safeErrorCode(error) }, "WhatsApp delivery ledger did not close cleanly");
  } finally {
    deliveryStore = null;
  }
}
