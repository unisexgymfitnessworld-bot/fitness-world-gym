import type { ApiEnvelope, AttendanceEntry, DashboardStats, DeveloperDiagnostics, DeveloperOrphanMember, GatewayHealth, GymClosure, LogEntry, Member, MemberInput, MemberNotificationEvent, NotificationDeliverySummary, NotificationSendResponse, OrphanAssignmentResult, OwnerReportSettings, PaymentClaim, PaymentReceipt, PaymentReceiptInput, PaymentReceiptSummary, ReminderDeliveryIssue, RenewalHistoryEntry, Trainer, TrainerAccount, TrainerWorkspace, SystemConfigSettings } from "../types";
import { supabase } from "./supabase";

export const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, "") ?? "";
export const isApiConfigured = apiBaseUrl.length > 0 && supabase !== null;

async function authHeader(): Promise<Record<string, string>> {
  if (!supabase) {
    return {};
  }
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) {
    return {};
  }
  return {
    Authorization: `Bearer ${data.session.access_token}`,
  };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!apiBaseUrl) {
    throw new Error("API base URL is not configured");
  }

  const headers = new Headers(init.headers);
  headers.set("Content-Type", "application/json");
  const controller = new AbortController();
  const onAbort = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) onAbort();
  else init.signal?.addEventListener("abort", onAbort, { once: true });
  const timeoutMs = path.startsWith("/trainer/data-") ? 60_000 : 20_000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("The connection took too long. Check your connection and refresh before retrying."));
    }, timeoutMs);
  });
  const operation = async (): Promise<T> => {
    const auth = await authHeader();
    if (controller.signal.aborted) throw new Error("Request cancelled.");
    Object.entries(auth).forEach(([key, value]) => headers.set(key, value));
    const response = await fetch(`${apiBaseUrl}${path}`, { ...init, signal: controller.signal, headers });
    const payload = (await response.json()) as ApiEnvelope<T>;
    if (!response.ok || !payload.success || payload.data === undefined) {
      throw new Error(payload.error?.message ?? "Request failed");
    }
    return payload.data;
  };
  try {
    return await Promise.race([operation(), timeout]);
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener("abort", onAbort);
  }
}

type TrainerWhatsAppFollowupSettings = {
  verified: boolean;
  dailyEnabled: boolean;
  sendingAvailable: boolean;
  phoneLast4: string | null;
  challengePending: boolean;
  linkMessage?: string;
  linkDelivered?: boolean;
  queued?: number;
};

type TrainerWhatsAppFollowupAction =
  | { action: "link"; phone: string }
  | { action: "daily"; enabled: boolean }
  | { action: "queue" | "unlink" };

type ReminderChannel = "sms" | "whatsapp";

type WorkspaceSettings = {
  linked: boolean;
  primary: boolean;
  trainerEmails: string[];
  channelSettings?: Record<ReminderChannel, { paused: boolean; providerReady: boolean }>;
  emailReceiptsConfigured?: boolean;
  whatsappReceiptsConfigured?: boolean;
};

export const api = {
  restoreGymData: (data: unknown, confirmation: string) => request<Record<string, number>>("/trainer/data-restore", {
    method: "POST", body: JSON.stringify({ data, confirmation }),
  }),
  exportGymData: () => request<{data: unknown; digest: string}>("/trainer/data-export"),
  resetGymData: (digest: string, confirmation: string) => request("/trainer/data-reset", {method:"POST",body:JSON.stringify({digest,confirmation})}),
  smsGateSettings: () => request<{ configured: boolean }>("/trainer/smsgate"),
  saveSmsGate: (input: { username: string; password: string; deviceId: string }) =>
    request<{ configured: boolean }>("/trainer/smsgate", { method: "PUT", body: JSON.stringify(input) }),
  removeSmsGate: () => request<{ configured: boolean }>("/trainer/smsgate", { method: "DELETE" }),
  workspaceSettings: () => request<WorkspaceSettings>("/trainer/workspace-settings"),
  setGymReminderPause: (channel: ReminderChannel, paused: boolean) =>
    request<WorkspaceSettings>("/trainer/workspace-settings", {
      method: "PUT", body: JSON.stringify({ channel, paused }),
    }),
  trainerWhatsAppFollowups: () => request<TrainerWhatsAppFollowupSettings>("/trainer-followups/whatsapp"),
  updateTrainerWhatsAppFollowups: (input: TrainerWhatsAppFollowupAction) =>
    request<TrainerWhatsAppFollowupSettings>("/trainer-followups/whatsapp", {
      method: "POST", body: JSON.stringify(input),
    }),
  login: (email: string, password: string) =>
    request<{ token: string; trainer: Trainer }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),
  me: () => request<{ trainer: Trainer }>("/auth/me"),
  getWhatsAppGatewayStatus: (includeQr = true) =>
    request<{
      success: boolean;
      status: string;
      qrReady: boolean;
      pendingInboundClaims?: number;
      qrRetries: number;
      qrImage?: string;
      gatewayUrl?: string;
      canManageGateway?: boolean;
      smsEnabled?: boolean;
      smsConfigured?: boolean;
      smsAutoPaused?: boolean;
      whatsappEnabled?: boolean;
      whatsAppConfigured?: boolean;
      whatsappAutoPaused?: boolean;
      whatsappProvider?: "none" | "ultramsg" | "self_hosted";
    }>(`/whatsapp-gateway/status?includeQr=${includeQr ? "true" : "false"}`),
  resetWhatsAppGateway: () =>
    request<{ success: boolean; message: string }>("/whatsapp-gateway/reset", {
      method: "POST",
    }),
  gatewayHealth: () => request<GatewayHealth | null>("/gateway-health"),
  developerDiagnostics: () => request<DeveloperDiagnostics>("/developer/diagnostics"),
  developerLogs: () => request<LogEntry[]>("/developer/logs"),
  pingDb: () => request<{ latency: number; supabase: string; checkedAt: string }>("/developer/ping-db"),
  saveSystemSettings: (input: Partial<SystemConfigSettings>) =>
    request<{ message: string }>("/developer/settings", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  testNotification: (type: "sms" | "whatsapp", phone: string, message: string) =>
    request<{ requestId: string }>("/developer/test-notification", {
      method: "POST",
      body: JSON.stringify({ type, phone, message }),
    }),
  runDeveloperFix: (action: "expire-members" | "send-sms-reminder") =>
    request<{ message: string; changed?: number; sent?: number }>("/developer/fix", {
      method: "POST",
      body: JSON.stringify({ action }),
    }),
  developerOrphans: () => request<DeveloperOrphanMember[]>("/developer/orphans"),
  assignOrphanMember: (memberId: string, targetUserId: string) =>
    request<OrphanAssignmentResult>(`/developer/orphans/${memberId}/assign`, {
      method: "POST",
      body: JSON.stringify({ targetUserId }),
    }),
  trainerAccounts: () => request<TrainerAccount[]>("/developer/accounts"),
  developerWorkspace: () => request<TrainerWorkspace>("/developer/workspace"),
  linkTrainerWorkspace: (primaryOwnerUserId: string, secondaryOwnerUserId: string) =>
    request<{
      workspaceOwnerUserId: string;
      ownerAccounts: number;
      members: number;
      receipts: number;
      renewals: number;
      gymClosures: number;
      consentEvents: number;
      notificationDeliveries: number;
      messageEvents: number;
    }>("/developer/workspace/link", {
      method: "POST",
      body: JSON.stringify({ primaryOwnerUserId, secondaryOwnerUserId }),
    }),
  createTrainerAccount: (input: { email: string; name: string; role: "developer" | "trainer"; password: string }) =>
    request<TrainerAccount>("/developer/accounts", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  updateTrainerAccount: (id: string, input: { email?: string; name: string; role: "developer" | "trainer"; password?: string }) =>
    request<TrainerAccount>(`/developer/accounts/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  deleteTrainerAccount: (id: string) =>
    request<{ message: string }>(`/developer/accounts/${id}`, {
      method: "DELETE",
    }),
  transferTrainerWorkspace: (id: string, targetUserId: string) =>
    request<{ message: string; members: number; receipts: number; renewals: number; gymClosures: number }>(`/developer/accounts/${id}/transfer`, {
      method: "POST",
      body: JSON.stringify({ targetUserId }),
    }),
  members: (options?: {
    search?: string;
    status?: string;
    goal?: string;
    payment?: string;
    openBalance?: boolean;
    dueSoon?: boolean;
    sort?: string;
    page?: number;
    limit?: number;
  }) => {
    const params = new URLSearchParams();
    if (options) {
      if (options.search) params.append("search", options.search);
      if (options.status) params.append("status", options.status);
      if (options.goal) params.append("goal", options.goal);
      if (options.payment) params.append("payment", options.payment);
      if (options.openBalance !== undefined) params.append("open_balance", String(options.openBalance));
      if (options.dueSoon !== undefined) params.append("due_soon", String(options.dueSoon));
      if (options.sort) params.append("sort", options.sort);
      if (options.page !== undefined) params.append("page", String(options.page));
      if (options.limit !== undefined) params.append("limit", String(options.limit));
    }
    const query = params.toString();
    return request<Member[]>(`/members${query ? `?${query}` : ""}`);
  },
  createMember: (input: MemberInput, signupId?: string) =>
    request<Member>("/members", {
      method: "POST",
      headers: signupId ? { "Idempotency-Key": signupId } : undefined,
      body: JSON.stringify(input),
    }),
  createMembers: (inputs: MemberInput[], signupId?: string) =>
    request<Member[]>("/members/bulk", {
      method: "POST",
      headers: signupId ? { "Idempotency-Key": signupId } : undefined,
      body: JSON.stringify(inputs),
    }),
  updateMember: (id: string, input: MemberInput) =>
    request<Member>(`/members/${id}`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),
  renewMember: (id: string, membershipStart: string, membershipDue: string, feesAmount: number, planType?: string, paymentStatus?: string, partialPaidAmount?: number, paymentMethod?: string, idempotencyKey?: string) =>
    request<Member>(`/members/${id}/renew`, {
      method: "PATCH",
      body: JSON.stringify({ membershipStart, membershipDue, feesAmount, planType, paymentStatus, partialPaidAmount, paymentMethod, idempotencyKey }),
    }),
  paymentReceipts: (memberId: string) => request<PaymentReceipt[]>(`/members/${memberId}/payments`),
  allPaymentReceipts: () => request<PaymentReceipt[]>("/members/payments/all"),
  renewalHistory: (memberId: string) => request<RenewalHistoryEntry[]>(`/members/${memberId}/renewals`),
  allRenewalHistory: () => request<RenewalHistoryEntry[]>("/members/renewals/all"),
  createPaymentReceipt: (memberId: string, input: PaymentReceiptInput) =>
    request<{ receipt: PaymentReceipt; member: Member }>(`/members/${memberId}/payments`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  suspendMember: (id: string) =>
    request<Member>(`/members/${id}/suspend`, {
      method: "PATCH",
    }),
  deleteMember: (id: string) =>
    request<Member>(`/members/${id}`, {
      method: "DELETE",
    }),
  dashboardStats: () => request<DashboardStats>("/dashboard/stats"),
  paymentReceiptSummary: (windows: { rangeStart: string | null; rangeEnd: string | null; currentMonthStart: string; currentMonthEnd: string; selectedMonthStart: string | null; selectedMonthEnd: string | null }) => {
    const params = new URLSearchParams({
      currentMonthStart: windows.currentMonthStart,
      currentMonthEnd: windows.currentMonthEnd,
    });
    if (windows.rangeStart && windows.rangeEnd) {
      params.set("rangeStart", windows.rangeStart);
      params.set("rangeEnd", windows.rangeEnd);
    }
    if (windows.selectedMonthStart && windows.selectedMonthEnd) {
      params.set("selectedMonthStart", windows.selectedMonthStart);
      params.set("selectedMonthEnd", windows.selectedMonthEnd);
    }
    return request<PaymentReceiptSummary>(`/dashboard/payment-summary?${params.toString()}`);
  },
  attendance: (memberId: string) => request<AttendanceEntry[]>(`/attendance/${memberId}`),
  latestAttendance: () => request<AttendanceEntry[]>("/attendance/latest"),
  allAttendance: () => request<AttendanceEntry[]>("/attendance"),
  gymClosures: () => request<GymClosure[]>("/gym-closures"),
  reminderDeliveryIssues: () => request<ReminderDeliveryIssue[]>("/notifications/reminder-issues"),
  notificationDeliverySummary: () => request<NotificationDeliverySummary>("/notifications/summary"),
  reviewReminderDeliveryIssue: (id: string) =>
    request<{ reviewed: boolean }>(`/notifications/reminder-issues/${id}/review`, { method: "POST" }),
  paymentClaims: () => request<PaymentClaim[]>("/payment-claims"),
  reviewPaymentClaim: (id: string, input: { action: "approve" | "reject"; memberId?: string; amount?: number; method?: string; paidOn?: string; note?: string }) =>
    request<{ claim: unknown; receipt?: unknown; duplicate?: boolean }>(`/payment-claims/${id}/${input.action}`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  memberNotificationHistory: (memberId: string) => request<MemberNotificationEvent[]>(`/members/${memberId}/messages`),
  ownerReportSettings: () => request<OwnerReportSettings>("/owner-reports/settings"),
  saveOwnerReportSettings: (input: Pick<OwnerReportSettings, "monthlyReportEnabled" | "emailEnabled" | "whatsappEnabled" | "whatsappRecipient">) =>
    request<OwnerReportSettings>("/owner-reports/settings", { method: "PUT", body: JSON.stringify(input) }),
  createGymClosure: (closureDate: string, name: string) =>
    request<GymClosure>("/gym-closures", {
      method: "POST",
      body: JSON.stringify({ closureDate, name }),
    }),
  deleteGymClosure: (id: string) =>
    request<{ message: string }>(`/gym-closures/${id}`, { method: "DELETE" }),
  createAttendance: (memberId: string, visitDate: string, weightKg?: number) =>
    request<AttendanceEntry>("/attendance", {
      method: "POST",
      body: JSON.stringify({ memberId, visitDate, weightKg }),
    }),
  sendSms: (memberId: string, message: string) =>
    request<NotificationSendResponse>("/sms/send", {
      method: "POST",
      body: JSON.stringify({ member_id: memberId, message, type: "sms" }),
    }),
  sendWhatsApp: (memberId: string, message: string) =>
    request<NotificationSendResponse>("/sms/send", {
      method: "POST",
      body: JSON.stringify({ member_id: memberId, message, type: "whatsapp" }),
    }),
};
