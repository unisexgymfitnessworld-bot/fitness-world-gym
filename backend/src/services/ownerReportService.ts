import { HttpError } from "../lib/httpError.js";
import { env } from "../lib/env.js";
import { getSupabaseAdmin } from "../lib/supabase.js";

export interface OwnerReportSettingsInput {
  monthlyReportEnabled: boolean;
  emailEnabled: boolean;
  whatsappEnabled: boolean;
  whatsappRecipient: string;
}

function currentMonthStartInIndia(date = new Date()): string {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-01`;
}

function normalizeReportPhone(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  const normalized = raw.startsWith("+") ? `+${digits}` : digits.length === 10 ? `+91${digits}` : `+${digits}`;
  if (!/^\+[1-9][0-9]{7,14}$/.test(normalized)) {
    throw new HttpError(400, "INVALID_OWNER_REPORT_PHONE", "Enter the owner WhatsApp number with country code, such as +919876543210.");
  }
  return normalized;
}

async function listOwnerEmails(workspaceOwnerUserId: string): Promise<string[]> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (error) throw new HttpError(500, "OWNER_REPORT_ACCOUNTS_UNAVAILABLE", "Could not load the owner account emails");
  const { data: memberships, error: membershipError } = await admin
    .from("trainer_workspace_members")
    .select("user_id,workspace_owner_user_id");
  if (membershipError && membershipError.code !== "42P01") {
    throw new HttpError(500, "OWNER_REPORT_WORKSPACE_UNAVAILABLE", "Could not load the owner workspace");
  }
  const ownerById = new Map((memberships ?? []).map((membership) => [membership.user_id, membership.workspace_owner_user_id]));
  return [...new Set(data.users
    .filter((user) => user.app_metadata?.role === "trainer" &&
      (user.id === workspaceOwnerUserId || ownerById.get(user.id) === workspaceOwnerUserId))
    .map((user) => user.email?.trim().toLowerCase())
    .filter((email): email is string => Boolean(email)))].sort();
}

async function isWhatsAppConfigured(): Promise<boolean> {
  const admin = getSupabaseAdmin();
  const { data, error } = await admin.from("whatsapp_sessions").select("value").eq("key", "system_config_settings").maybeSingle();
  if (error && error.code !== "42P01") return false;
  const stored = data?.value;
  const settings = typeof stored === "string" ? (() => {
    try { return JSON.parse(stored) as Record<string, string>; } catch { return {}; }
  })() : (stored && typeof stored === "object" ? stored as Record<string, string> : {});
  if (settings.whatsapp_enabled === "false") return false;
  const provider = settings.whatsapp_provider || (env.WHATSAPP_INSTANCE_ID && env.WHATSAPP_INSTANCE_ID !== "self_hosted" ? "ultramsg" : "self_hosted");
  if (provider === "self_hosted") {
    const gatewayUrl = settings.whatsapp_gateway_url || env.WHATSAPP_GATEWAY_URL;
    const gatewayToken = settings.whatsapp_gateway_token || env.WHATSAPP_GATEWAY_TOKEN;
    if (!gatewayUrl || !gatewayToken) return false;
    try {
      const url = new URL(gatewayUrl);
      return url.protocol === "https:" && !url.username && !url.password && ["", "/"].includes(url.pathname) &&
        !url.search && !url.hash && url.hostname !== "railway.app" && !url.hostname.endsWith(".railway.app") &&
        url.hostname !== "gymos-whatsapp-gateway.onrender.com";
    } catch {
      return false;
    }
  }
  if (provider === "ultramsg") return Boolean((settings.whatsapp_instance_id || env.WHATSAPP_INSTANCE_ID) && (settings.whatsapp_token || env.WHATSAPP_TOKEN));
  return false;
}

export async function getOwnerReportSettings(workspaceOwnerUserId: string) {
  const admin = getSupabaseAdmin();
  const [{ data: settings, error: settingsError }, ownerEmails] = await Promise.all([
    admin.from("gym_owner_report_settings")
      .select("monthly_report_enabled,email_enabled,whatsapp_enabled,whatsapp_recipient,updated_at")
      .eq("workspace_owner_user_id", workspaceOwnerUserId)
      .maybeSingle(),
    listOwnerEmails(workspaceOwnerUserId),
  ]);
  if (settingsError) throw new HttpError(500, "OWNER_REPORT_SETTINGS_LOAD_FAILED", "Could not load monthly report settings");

  let lastReport = null;
  const { data: report, error: reportError } = await admin.from("gym_owner_monthly_reports")
    .select("id,period_start,created_at")
    .eq("workspace_owner_user_id", workspaceOwnerUserId)
    .order("period_start", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (reportError) throw new HttpError(500, "OWNER_REPORT_HISTORY_LOAD_FAILED", "Could not load the latest monthly report status");
  if (report) {
    const { data: deliveries, error: deliveryError } = await admin.from("gym_owner_report_deliveries")
      .select("status")
      .eq("report_id", report.id);
    if (deliveryError) throw new HttpError(500, "OWNER_REPORT_DELIVERIES_LOAD_FAILED", "Could not load report delivery status");
    const statuses = (deliveries ?? []).map((delivery) => delivery.status);
    lastReport = {
      periodStart: report.period_start,
      createdAt: report.created_at,
      sent: statuses.filter((status) => status === "sent").length,
      pending: statuses.filter((status) => status === "pending" || status === "sending").length,
      failed: statuses.filter((status) => status === "failed").length,
      unknown: statuses.filter((status) => status === "unknown").length,
    };
  }
  return {
    monthlyReportEnabled: settings?.monthly_report_enabled ?? false,
    emailEnabled: settings?.email_enabled ?? true,
    whatsappEnabled: settings?.whatsapp_enabled ?? true,
    whatsappRecipient: settings?.whatsapp_recipient ?? "",
    ownerEmails,
    emailConfigured: Boolean(env.RESEND_API_KEY && env.OWNER_REPORT_FROM_EMAIL),
    schedule: "Last day of each month at 9:00 AM India time",
    lastReport,
  };
}

export async function saveOwnerReportSettings(workspaceOwnerUserId: string, actorUserId: string, input: OwnerReportSettingsInput) {
  const whatsappRecipient = normalizeReportPhone(input.whatsappRecipient);
  if (input.monthlyReportEnabled) {
    if (input.whatsappEnabled && !whatsappRecipient) {
      throw new HttpError(400, "OWNER_REPORT_WHATSAPP_RECIPIENT_REQUIRED", "Enter the owner WhatsApp destination or turn off WhatsApp reports.");
    }
    const ownerEmails = input.emailEnabled ? await listOwnerEmails(workspaceOwnerUserId) : [];
    if (input.emailEnabled && ownerEmails.length < 2) {
      throw new HttpError(409, "OWNER_REPORT_OWNER_ACCOUNTS_NOT_LINKED", "Link the gym’s trainer accounts before enabling email reports, or turn off email reports.");
    }
    const emailReady = input.emailEnabled && ownerEmails.length >= 2 && Boolean(env.RESEND_API_KEY && env.OWNER_REPORT_FROM_EMAIL);
    const whatsappReady = input.whatsappEnabled && Boolean(whatsappRecipient) && await isWhatsAppConfigured();
    if (!emailReady && !whatsappReady) {
      throw new HttpError(409, "OWNER_REPORT_DELIVERY_NOT_READY", "Configure the owner WhatsApp gateway or email sending to the linked trainers before enabling the schedule.");
    }
  }

  const admin = getSupabaseAdmin();
  const { data: existing, error: existingError } = await admin.from("gym_owner_report_settings")
    .select("monthly_report_enabled,next_report_period_start")
    .eq("workspace_owner_user_id", workspaceOwnerUserId)
    .maybeSingle();
  if (existingError) throw new HttpError(500, "OWNER_REPORT_SETTINGS_LOAD_FAILED", "Could not load monthly report settings");
  const nextReportPeriodStart = input.monthlyReportEnabled
    ? existing?.monthly_report_enabled && existing.next_report_period_start
      ? existing.next_report_period_start
      : currentMonthStartInIndia()
    : existing?.next_report_period_start ?? null;
  const { error } = await admin.from("gym_owner_report_settings").upsert({
    workspace_owner_user_id: workspaceOwnerUserId,
    monthly_report_enabled: input.monthlyReportEnabled,
    email_enabled: input.emailEnabled,
    whatsapp_enabled: input.whatsappEnabled,
    whatsapp_recipient: whatsappRecipient,
    next_report_period_start: nextReportPeriodStart,
    updated_by_user_id: actorUserId,
  }, { onConflict: "workspace_owner_user_id" });
  if (error) throw new HttpError(500, "OWNER_REPORT_SETTINGS_SAVE_FAILED", "Could not save monthly report settings");
  return getOwnerReportSettings(workspaceOwnerUserId);
}
