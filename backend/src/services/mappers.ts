import type { AttendanceEntry, DbAttendanceEntry, DbMember, DbPaymentReceipt, DbRenewalHistoryEntry, Member, MemberInput, PaymentReceipt, PaymentReceiptInput, RenewalHistoryEntry } from "../types/index.js";

export function mapMember(row: DbMember): Member {
  return {
    id: row.id,
    regNo: row.reg_no,
    name: row.name,
    phone: row.phone,
    email: row.email ?? undefined,
    age: row.age,
    gender: row.gender,
    joinDate: row.join_date,
    weightKg: Number(row.weight_kg),
    heightCm: Number(row.height_cm),
    bmi: Number(row.bmi),
    goal: row.goal,
    goalOther: row.goal_other ?? undefined,
    healthProblem: row.health_problem ?? undefined,
    specialInstruction: row.special_instruction ?? undefined,
    warmupExercises: row.warmup_exercises ?? undefined,
    flexibilityTraining: row.flexibility_training ?? undefined,
    cardioTraining: row.cardio_training ?? undefined,
    planType: row.plan_type,
    membershipStart: row.membership_start,
    membershipDue: row.membership_due,
    feesAmount: Number(row.fees_amount),
    paymentStatus: row.payment_status,
    status: row.status,
    smsSent3days: row.sms_sent_3days,
    smsReminderOptIn: row.sms_reminder_opt_in ?? false,
    whatsappReminderOptIn: row.whatsapp_reminder_opt_in ?? false,
    whatsappReceiptOptIn: row.whatsapp_receipt_opt_in ?? false,
    smsReceiptOptIn: row.sms_receipt_opt_in ?? false,
    emailReceiptOptIn: row.email_receipt_opt_in ?? false,
    previousAccessUntil: row.previous_access_until ?? undefined,
    smsReminderConsentAt: row.sms_reminder_consent_at ?? undefined,
    whatsappReminderConsentAt: row.whatsapp_reminder_consent_at ?? undefined,
    ownerUserId: row.owner_user_id ?? undefined,
    avatar: row.avatar ?? undefined,
    trainingType: row.training_type,
    address: row.address,
    partialPaidAmount: Number(row.partial_paid_amount),
    openingBalanceAmount: Number(row.opening_balance_amount ?? 0),
    balanceAmount: Number(row.balance_amount),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export type MemberProfileInput = Pick<MemberInput,
  "name" | "phone" | "age" | "gender" | "weightKg" | "heightCm" | "goal" | "goalOther" |
  "healthProblem" | "specialInstruction" | "warmupExercises" | "flexibilityTraining" |
  "cardioTraining" | "avatar" | "trainingType" | "address">
  & Partial<Pick<MemberInput, "email" | "smsReminderOptIn" | "whatsappReminderOptIn" | "whatsappReceiptOptIn" | "smsReceiptOptIn" | "emailReceiptOptIn">>;

export function memberProfileToDb(input: MemberProfileInput) {
  return {
    name: input.name,
    phone: input.phone,
    email: input.email?.trim().toLowerCase() || null,
    age: input.age,
    gender: input.gender,
    weight_kg: input.weightKg,
    height_cm: input.heightCm,
    goal: input.goal,
    goal_other: input.goalOther ?? null,
    health_problem: input.healthProblem ?? null,
    special_instruction: input.specialInstruction ?? null,
    warmup_exercises: input.warmupExercises ?? null,
    flexibility_training: input.flexibilityTraining ?? null,
    cardio_training: input.cardioTraining ?? null,
    avatar: input.avatar ?? null,
    training_type: input.trainingType,
    address: input.address,
    sms_reminder_opt_in: input.smsReminderOptIn,
    whatsapp_reminder_opt_in: input.whatsappReminderOptIn,
    whatsapp_receipt_opt_in: input.whatsappReceiptOptIn,
    sms_receipt_opt_in: input.smsReceiptOptIn,
    email_receipt_opt_in: input.emailReceiptOptIn,
  };
}

export function memberInputToDb(input: MemberInput) {
  return {
    ...memberProfileToDb(input),
    join_date: input.joinDate,
    plan_type: input.planType,
    membership_start: input.membershipStart,
    membership_due: input.membershipDue,
    fees_amount: input.feesAmount,
    payment_status: input.paymentStatus,
    partial_paid_amount: input.partialPaidAmount,
    balance_amount: input.balanceAmount,
  };
}

export function mapAttendance(row: DbAttendanceEntry): AttendanceEntry {
  return {
    id: row.id,
    memberId: row.member_id,
    visitDate: row.visit_date,
    weightKg: row.weight_kg ?? undefined,
    createdAt: row.created_at,
  };
}

export function paymentReceiptInputToDb(memberId: string, ownerUserId: string | null, input: PaymentReceiptInput, receiptNo: string) {
  return {
    member_id: memberId,
    owner_user_id: ownerUserId,
    receipt_no: receiptNo,
    paid_on: input.paidOn,
    amount: input.amount,
    method: input.method,
    note: input.note ?? "",
  };
}

export function mapPaymentReceipt(row: DbPaymentReceipt): PaymentReceipt {
  return {
    id: row.id,
    memberId: row.member_id,
    receiptNo: row.receipt_no,
    paidOn: row.paid_on,
    membershipStart: row.membership_start ?? undefined,
    amount: Number(row.amount),
    openingBalanceAmount: Number(row.opening_balance_amount ?? 0),
    method: row.method,
    note: row.note,
    createdAt: row.created_at,
    deliveryStatus: row.payment_receipt_deliveries?.status,
    deliveryError: row.payment_receipt_deliveries?.last_error_code ?? undefined,
    deliveryChannels: row.payment_receipt_channel_deliveries?.map((delivery) => ({
      channel: delivery.channel,
      status: delivery.status,
      error: delivery.last_error_code ?? undefined,
    })),
  };
}

export function mapRenewalHistory(row: DbRenewalHistoryEntry): RenewalHistoryEntry {
  return {
    id: row.id,
    memberId: row.member_id,
    oldPlanType: row.old_plan_type,
    newPlanType: row.new_plan_type,
    oldStartDate: row.old_start_date,
    oldDueDate: row.old_due_date,
    newStartDate: row.new_start_date,
    newDueDate: row.new_due_date,
    amount: Number(row.amount),
    paymentStatus: row.payment_status,
    renewedOn: row.renewed_on,
    createdAt: row.created_at,
  };
}
