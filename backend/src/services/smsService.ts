import { HttpError } from "../lib/httpError.js";
import { env, requireEnv } from "../lib/env.js";

interface Fast2SmsResponse {
  return?: boolean;
  request_id?: string;
  message?: string[];
}

export async function sendSms(phone: string, message: string): Promise<string> {
  const cleanPhone = phone.replace(/\D/g, "");
  const targetPhone = cleanPhone.slice(-10);

  if (targetPhone.length !== 10) {
    throw new HttpError(400, "INVALID_PHONE", `Phone number must be a valid 10-digit number (got: ${phone})`);
  }

  const response = await fetch("https://www.fast2sms.com/dev/bulkV2", {
    method: "POST",
    headers: {
      authorization: requireEnv("FAST2SMS_API_KEY"),
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      route: "q",
      message,
      language: "english",
      numbers: targetPhone,
      flash: 0,
    }),
  });

  const payload = (await response.json()) as Fast2SmsResponse;
  if (!response.ok || payload.return !== true) {
    throw new HttpError(502, "FAST2SMS_FAILED", payload.message?.join(", ") ?? "Fast2SMS request failed");
  }

  return payload.request_id ?? "sent";
}

export async function sendWhatsApp(phone: string, message: string): Promise<string> {
  const cleanPhone = phone.replace(/\D/g, "").slice(-10);
  if (cleanPhone.length !== 10) {
    throw new HttpError(400, "INVALID_PHONE", "Phone number must be a valid 10-digit number");
  }

  const configuredProvider = env.WHATSAPP_PROVIDER;
  const instanceId = env.WHATSAPP_INSTANCE_ID;
  const token = env.WHATSAPP_TOKEN;
  const gatewayUrl = env.WHATSAPP_GATEWAY_URL?.replace(/\/$/, "");
  const gatewayToken = env.WHATSAPP_GATEWAY_TOKEN;
  const provider = configuredProvider || (instanceId && token ? "ultramsg" : "self_hosted");

  if (provider === "ultramsg") {
    if (!instanceId || !token) {
      throw new HttpError(503, "WHATSAPP_NOT_CONFIGURED", "UltraMsg instance ID and token are not configured");
    }
    const params = new URLSearchParams({ token, to: `91${cleanPhone}`, body: message, priority: "10" });
    const response = await fetch(`https://api.ultramsg.com/${encodeURIComponent(instanceId)}/messages/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const payload = await response.json().catch(() => ({})) as { sent?: boolean | string; id?: string; error?: string | { message?: string } };
    if (!response.ok || (payload.sent !== true && payload.sent !== "true")) {
      const detail = typeof payload.error === "string" ? payload.error : payload.error?.message;
      throw new HttpError(502, "WHATSAPP_SEND_FAILED", detail ?? "UltraMsg could not send this message");
    }
    return payload.id ?? "sent";
  }

  if (provider !== "self_hosted" || !gatewayUrl || !gatewayToken) {
    throw new HttpError(503, "WHATSAPP_NOT_CONFIGURED", "Configure a WhatsApp provider, gateway URL, and gateway token");
  }

  const response = await fetch(`${gatewayUrl}/send`, {
    method: "POST",
    headers: { Authorization: `Bearer ${gatewayToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ to: `91${cleanPhone}`, message }),
    signal: AbortSignal.timeout(20_000),
  });
  const payload = await response.json().catch(() => ({})) as { success?: boolean; messageId?: string; error?: string };
  if (!response.ok || payload.success !== true) {
    throw new HttpError(response.status >= 500 ? 502 : response.status, "WHATSAPP_SEND_FAILED", payload.error ?? "WhatsApp gateway could not send this message");
  }
  return payload.messageId ?? "sent";
}

