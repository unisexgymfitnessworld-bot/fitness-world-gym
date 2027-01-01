export const genderOptions = ["Male", "Female", "Other"] as const;
export const goalOptions = ["Weight Loss", "Weight Gain", "Muscle Gain", "General Fitness", "Other"] as const;
export const planOptions = ["1 Month", "2 Months", "3 Months", "6 Months", "1 Year", "Custom"] as const;
export const paymentOptions = ["Paid", "Pending", "Partially Paid"] as const;
export const paymentMethodOptions = ["Cash", "UPI", "Card", "Bank Transfer", "Other"] as const;
export const statusOptions = ["Scheduled", "Active", "Expired", "Suspended", "Deleted"] as const;
export const trainingTypeOptions = ["Personal", "General", "Couple"] as const;

export type Gender = (typeof genderOptions)[number];
export type Goal = (typeof goalOptions)[number];
export type PlanType = (typeof planOptions)[number];
export type PaymentStatus = (typeof paymentOptions)[number];
export type PaymentMethod = (typeof paymentMethodOptions)[number];
export type MemberStatus = (typeof statusOptions)[number];
export type TrainingType = (typeof trainingTypeOptions)[number];

export interface Trainer {
  id: string;
  name: string;
  email: string;
  role: "developer" | "trainer";
  avatar?: string;
}

export interface Member {
  id: string;
  regNo: string;
  name: string;
  phone: string;
  email?: string;
  age: number;
  gender: Gender;
  joinDate: string;
  weightKg: number;
  heightCm: number;
  bmi: number;
  goal: Goal;
  goalOther?: string;
  healthProblem?: string;
  specialInstruction?: string;
  warmupExercises?: string;
  flexibilityTraining?: string;
  cardioTraining?: string;
  planType: PlanType;
  membershipStart: string;
  membershipDue: string;
  feesAmount: number;
  paymentStatus: PaymentStatus;
  status: MemberStatus;
  smsSent3days: boolean;
  smsReminderOptIn: boolean;
  whatsappReminderOptIn: boolean;
  whatsappReceiptOptIn?: boolean;
  smsReceiptOptIn?: boolean;
  emailReceiptOptIn?: boolean;
  previousAccessUntil?: string;
  smsReminderConsentAt?: string;
  whatsappReminderConsentAt?: string;
  ownerUserId?: string;
  avatar?: string;
  trainingType: TrainingType;
  address: string;
  partialPaidAmount: number;
  openingBalanceAmount: number;
  balanceAmount: number;
  createdAt: string;
  updatedAt: string;
}

export interface TrainerAccount {
  id: string;
  email: string;
  name: string;
  role: "developer" | "trainer";
  createdAt: string;
  confirmed: boolean;
  currentUser: boolean;
}

export interface TrainerWorkspace {
  members: Array<{ userId: string; workspaceOwnerUserId: string }>;
  primaryOwnerUserId: string | null;
}

export interface OwnerReportSettings {
  monthlyReportEnabled: boolean;
  emailEnabled: boolean;
  whatsappEnabled: boolean;
  whatsappRecipient: string;
  ownerEmails: string[];
  emailConfigured: boolean;
  schedule: string;
  lastReport: null | {
    periodStart: string;
    createdAt: string;
    sent: number;
    pending: number;
    failed: number;
    unknown: number;
  };
}

export interface MemberNotificationEvent {
  id: string;
  source: "manual" | "scheduled";
  channel: "sms" | "whatsapp";
  outcome: "sent" | "failed" | "unknown" | "pending" | "sending";
  occurredAt: string;
  scheduledFor?: string;
  reminderType?: "renewal_3day" | "renewal_due" | "balance_overdue";
  providerRequestId?: string | null;
  errorCode?: string | null;
  reviewedAt?: string | null;
}

export interface SystemConfigSettings {
  sms_enabled: string;
  sms_provider: "fast2sms" | "twilio" | "smsgate";
  smsgate_username?: string;
  smsgate_password?: string;
  smsgate_device_id?: string;
  whatsapp_enabled: string;
  whatsapp_provider: "none" | "ultramsg" | "self_hosted";
  whatsapp_gateway_url: string;
  whatsapp_gateway_token: string;
  developer_alert_whatsapp?: string;
  whatsapp_instance_id: string;
  whatsapp_token: string;
  fast2sms_api_key: string;
  db_keep_alive_enabled: string;
  sms_auto_reminder_paused: string;
  whatsapp_auto_reminder_paused: string;
}

export interface GatewayHealth {
  status: "connected" | "disconnected" | "unavailable" | "unconfigured";
  checked_at: string;
  last_connected_at: string | null;
  failure_count: number;
  incident_started_at: string | null;
  active_incident_id?: string | null;
  last_metrics_at?: string | null;
  uptime_seconds?: number | null;
  memory_rss_mb?: number | null;
  disk_total_mb?: number | null;
  disk_free_mb?: number | null;
}

export interface DeveloperDiagnostics {
  api: "ok";
  supabase: "ok" | "error";
  smsConfigured: boolean;
  whatsAppConfigured?: boolean;
  gatewayHealth?: GatewayHealth | null;
  gatewayAlertDeliveries?: Array<{
    recipient_email: string;
    status: "pending" | "sent" | "failed";
    attempts: number;
    last_error: string | null;
    sent_at: string | null;
  }>;
  memberOwnershipReady: boolean;
  orphanMembers: number;
  expiredActiveMembers: number;
  accounts: {
    total: number;
    developers: number;
    trainers: number;
  };
  cron: {
    expiry: string;
    sms: string;
  };
  checkedAt: string;
  totalMembers?: number;
  totalAttendance?: number;
  settings?: SystemConfigSettings;
}

export interface DeveloperOrphanMember {
  id: string;
  regNo: string;
  name: string;
  membershipStart: string;
  membershipDue: string;
  status: MemberStatus;
}

export interface OrphanAssignmentResult {
  message: string;
  memberId: string;
  regNo: string;
  receipts: number;
  renewals: number;
}

export interface LogEntry {
  timestamp: string;
  level: "info" | "warn" | "error";
  event: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface MemberInput {
  name: string;
  phone: string;
  email?: string;
  age: number;
  gender: Gender;
  joinDate: string;
  weightKg: number;
  heightCm: number;
  goal: Goal;
  goalOther?: string;
  healthProblem?: string;
  specialInstruction?: string;
  warmupExercises?: string;
  flexibilityTraining?: string;
  cardioTraining?: string;
  planType: PlanType;
  membershipStart: string;
  membershipDue: string;
  feesAmount: number;
  paymentStatus: PaymentStatus;
  avatar?: string;
  trainingType: TrainingType;
  address: string;
  partialPaidAmount: number;
  balanceAmount: number;
  initialPaymentMethod?: PaymentMethod;
  smsReminderOptIn: boolean;
  whatsappReminderOptIn: boolean;
  whatsappReceiptOptIn?: boolean;
  smsReceiptOptIn?: boolean;
  emailReceiptOptIn?: boolean;
}

export interface AttendanceEntry {
  id: string;
  memberId: string;
  visitDate: string;
  weightKg?: number;
  createdAt: string;
}

export interface GymClosure {
  id: string;
  closureDate: string;
  name: string;
  createdAt: string;
}

export interface ReminderDeliveryIssue {
  id: string;
  memberId: string;
  reminderType: "renewal_3day" | "renewal_due" | "balance_overdue";
  channel: "sms" | "whatsapp";
  scheduledFor: string;
  status: "failed" | "unknown";
  attemptCount: number;
  nextAttemptAt: string;
  lastErrorCode?: string;
  updatedAt: string;
}

export interface PaymentClaim {
  id: string;
  providerMessageId: string;
  senderPhone: string;
  memberId: string | null;
  matchStatus: "matched" | "unmatched" | "ambiguous";
  message: string;
  receivedAt: string;
  status: "pending";
  memberName: string | null;
  memberRegNo: string | null;
  memberBalance: number;
}

export interface NotificationDeliverySummary {
  sentToday: number;
  sentThisMonth: number;
  smsSentThisMonth: number;
  whatsappSentThisMonth: number;
  remindersQueued: number;
  remindersFailed: number;
  remindersUnknown: number;
  messagesFailedThisMonth: number;
  messagesUnknownThisMonth: number;
  lastSentAt?: string | null;
  asOf?: string;
}

export interface NotificationSendResult {
  channel: "sms" | "whatsapp";
  status: "sent" | "failed" | "unknown" | "unavailable";
  requestId?: string;
  errorCode?: string;
}

export interface NotificationSendResponse {
  requestId: string;
  results?: NotificationSendResult[];
  partial?: boolean;
}

export interface PaymentReceipt {
  id: string;
  memberId: string;
  receiptNo: string;
  paidOn: string;
  membershipStart?: string;
  amount: number;
  openingBalanceAmount?: number;
  method: PaymentMethod;
  note: string;
  createdAt: string;
  deliveryStatus?: "pending" | "sending" | "sent" | "failed" | "unknown" | "skipped";
  deliveryError?: string;
  deliveryChannels?: Array<{
    channel: "email" | "sms";
    status: "pending" | "sending" | "sent" | "failed" | "unknown" | "skipped";
    error?: string;
  }>;
}

export interface PaymentReceiptSummary {
  allTimeCollectedAmount: number;
  thisMonthCollectedAmount: number;
  rangeCollectedAmount: number;
  rangeMemberIds: string[];
  activityMemberCount: number;
  activityMemberIds: string[];
  rangeNewMemberCount: number;
  rangeRenewalCount: number;
  currentMonthActivityMemberCount: number;
  currentMonthNewMemberCount: number;
  currentMonthRenewalCount: number;
  monthCollectedAmount: number;
  monthReceiptCount: number;
  monthMemberCount: number;
}

export interface PaymentReceiptInput {
  paidOn: string;
  amount: number;
  method: PaymentMethod;
  note?: string;
  receiptNo?: string;
  idempotencyKey: string;
}

export interface RenewalHistoryEntry {
  id: string;
  memberId: string;
  oldPlanType: PlanType;
  newPlanType: PlanType;
  oldStartDate: string;
  oldDueDate: string;
  newStartDate: string;
  newDueDate: string;
  amount: number;
  paymentStatus: PaymentStatus;
  renewedOn: string;
  createdAt: string;
}

export interface DashboardStats {
  total: number;
  active: number;
  dueThisWeek: number;
  pendingPayments: number;
}

export interface MemberFilters {
  query: string;
  status: "All" | MemberStatus;
  goal: "All Goals" | Goal;
  payment: "All Payments" | "Open Balance" | PaymentStatus;
  dueSoon: boolean;
  month: string;
  trainingType?: "All Training" | TrainingType;
  planType?: "All Plans" | PlanType;
}

export interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}

export type ToastTone = "success" | "error" | "info";

export interface ToastMessage {
  id: string;
  title: string;
  message: string;
  tone: ToastTone;
}
