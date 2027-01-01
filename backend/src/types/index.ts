import type { User } from "@supabase/supabase-js";
import type { Request } from "express";

export interface AuthenticatedRequest extends Request {
  authUser?: User;
  workspaceOwnerUserId?: string;
}

export type Gender = "Male" | "Female" | "Other";
export type Goal = "Weight Loss" | "Weight Gain" | "Muscle Gain" | "General Fitness" | "Other";
export type PlanType = "1 Month" | "2 Months" | "3 Months" | "6 Months" | "1 Year" | "Custom";
export type PaymentStatus = "Paid" | "Pending" | "Partially Paid";
export type PaymentMethod = "Cash" | "UPI" | "Card" | "Bank Transfer" | "Other";
export type MemberStatus = "Scheduled" | "Active" | "Expired" | "Suspended" | "Deleted";
export type TrainingType = "Personal" | "General" | "Couple";

export interface DbMember {
  id: string;
  reg_no: string;
  name: string;
  phone: string;
  email?: string | null;
  age: number;
  gender: Gender;
  join_date: string;
  weight_kg: number;
  height_cm: number;
  bmi: number;
  goal: Goal;
  goal_other: string | null;
  health_problem: string | null;
  special_instruction: string | null;
  warmup_exercises: string | null;
  flexibility_training: string | null;
  cardio_training: string | null;
  plan_type: PlanType;
  membership_start: string;
  membership_due: string;
  fees_amount: number;
  payment_status: PaymentStatus;
  status: MemberStatus;
  sms_sent_3days: boolean;
  sms_reminder_opt_in: boolean;
  whatsapp_reminder_opt_in: boolean;
  whatsapp_receipt_opt_in?: boolean;
  sms_receipt_opt_in?: boolean;
  email_receipt_opt_in?: boolean;
  previous_access_until?: string | null;
  sms_reminder_consent_at: string | null;
  whatsapp_reminder_consent_at: string | null;
  avatar: string | null;
  training_type: TrainingType;
  address: string;
  partial_paid_amount: number;
  opening_balance_amount: number;
  balance_amount: number;
  created_at: string;
  updated_at: string;
  owner_user_id?: string | null;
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

export interface DbAttendanceEntry {
  id: string;
  member_id: string;
  visit_date: string;
  weight_kg: number | null;
  created_at: string;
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
  owner_user_id: string;
  closure_date: string;
  name: string;
  created_at: string;
}

export type ReceiptDeliveryStatus = "pending" | "sending" | "sent" | "failed" | "unknown" | "skipped";

export interface DbPaymentReceipt {
  id: string;
  member_id: string;
  owner_user_id: string | null;
  receipt_no: string;
  paid_on: string;
  membership_start?: string | null;
  amount: number | string;
  opening_balance_amount: number;
  method: PaymentMethod;
  note: string;
  created_at: string;
  payment_receipt_deliveries?: { status: ReceiptDeliveryStatus; last_error_code: string | null } | null;
  payment_receipt_channel_deliveries?: Array<{ channel: "email" | "sms"; status: ReceiptDeliveryStatus; last_error_code: string | null }> | null;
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
  deliveryStatus?: ReceiptDeliveryStatus;
  deliveryError?: string;
  deliveryChannels?: Array<{ channel: "email" | "sms"; status: ReceiptDeliveryStatus; error?: string }>;
}

export interface PaymentReceiptInput {
  paidOn: string;
  amount: number;
  method: PaymentMethod;
  note?: string;
  receiptNo?: string;
  idempotencyKey: string;
}

export interface DbRenewalHistoryEntry {
  id: string;
  member_id: string;
  owner_user_id: string | null;
  old_plan_type: PlanType;
  new_plan_type: PlanType;
  old_start_date: string;
  old_due_date: string;
  new_start_date: string;
  new_due_date: string;
  amount: number | string;
  payment_status: PaymentStatus;
  renewed_on: string;
  created_at: string;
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

export interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}
