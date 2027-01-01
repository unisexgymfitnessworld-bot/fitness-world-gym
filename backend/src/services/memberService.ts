import { addMonths, format, parseISO } from "date-fns";
import { HttpError } from "../lib/httpError.js";
import { todayGymDate } from "../lib/gymDate.js";
import { fetchAllPages } from "../lib/paginate.js";
import { getSupabaseAdmin } from "../lib/supabase.js";
import type { DbMember, Member, MemberInput, MemberStatus, PaymentStatus, PlanType } from "../types/index.js";
import { mapMember, memberInputToDb, memberProfileToDb, type MemberProfileInput } from "./mappers.js";

interface ListMembersOptions {
  search?: string;
  status?: string;
  goal?: string;
  payment?: string;
  openBalance?: boolean;
  dueSoon?: boolean;
  sort?: string;
  page?: number;
  limit?: number;
}

function calculatePlanDueDate(startDate: string, planType: MemberInput["planType"]): string {
  switch (planType) {
    case "1 Month":
      return format(addMonths(parseISO(startDate), 1), "yyyy-MM-dd");
    case "2 Months":
      return format(addMonths(parseISO(startDate), 2), "yyyy-MM-dd");
    case "3 Months":
      return format(addMonths(parseISO(startDate), 3), "yyyy-MM-dd");
    case "6 Months":
      return format(addMonths(parseISO(startDate), 6), "yyyy-MM-dd");
    case "1 Year":
      return format(addMonths(parseISO(startDate), 12), "yyyy-MM-dd");
    case "Custom":
      return format(addMonths(parseISO(startDate), 1), "yyyy-MM-dd");
  }
}

function normalizeMembershipDates(input: MemberInput): MemberInput {
  if (input.planType === "Custom") {
    return input;
  }
  return {
    ...input,
    membershipDue: calculatePlanDueDate(input.membershipStart, input.planType),
  };
}

export async function listMembers(ownerUserId: string, options: ListMembersOptions = {}): Promise<Member[]> {
  const buildQuery = () => {
    let query = getSupabaseAdmin().from("members").select("*").eq("owner_user_id", ownerUserId);

    if (options.search) {
      const searchVal = options.search.trim();
      query = query.or(`name.ilike.%${searchVal}%,phone.ilike.%${searchVal}%,reg_no.ilike.%${searchVal}%`);
    }
    if (options.status && options.status !== "All") query = query.eq("status", options.status);
    if (options.goal && options.goal !== "All Goals") query = query.eq("goal", options.goal);
    if (options.payment && options.payment !== "All Payments") query = query.eq("payment_status", options.payment);
    if (options.openBalance) query = query.gt("balance_amount", 0);

    if (options.dueSoon) {
      const today = todayGymDate();
      const targetDate = todayGymDate(new Date(Date.now() + 3 * 86_400_000));
      query = query.eq("status", "Active").gte("membership_due", today).lte("membership_due", targetDate);
    }

    let sortColumn = "created_at";
    if (options.sort) {
      const [column, direction] = options.sort.split(":");
      if (column) {
        sortColumn = column;
        query = query.order(column, { ascending: direction !== "desc" });
      }
    } else {
      query = query.order(sortColumn, { ascending: false });
    }
    if (sortColumn !== "id") query = query.order("id", { ascending: true });
    return query;
  };

  const hasPagination = options.page !== undefined || options.limit !== undefined;
  if (hasPagination) {
    const page = options.page;
    const limit = options.limit;
    if (!Number.isInteger(page) || !Number.isInteger(limit) || (page ?? 0) < 1 || (limit ?? 0) < 1 || (limit ?? 0) > 500) {
      throw new HttpError(400, "INVALID_PAGINATION", "Page must be positive and limit must be between 1 and 500");
    }
    const from = ((page as number) - 1) * (limit as number);
    const { data, error } = await buildQuery().range(from, from + (limit as number) - 1);
    if (error) throw new HttpError(500, "MEMBERS_LIST_FAILED", error.message);
    return ((data ?? []) as DbMember[]).map(mapMember);
  }

  const rows = await fetchAllPages<DbMember>((from, to) => buildQuery().range(from, to), "MEMBERS_LIST_FAILED");
  return rows.map(mapMember);
}

export async function autoExpireMembers(): Promise<number> {
  const today = todayGymDate();
  
  // 1. Expire members whose plan ended before today
  const { data: expiredPlans, error: err1 } = await getSupabaseAdmin()
    .from("members")
    .update({ status: "Expired" })
    .in("status", ["Active", "Scheduled"])
    .lt("membership_due", today)
    .select("*");

  if (err1) {
    throw new HttpError(500, "AUTO_EXPIRE_FAILED", err1.message);
  }

  // 2. Expire members whose plan ends today and payment is NOT fully Paid
  const { data: unpaidDues, error: err2 } = await getSupabaseAdmin()
    .from("members")
    .update({ status: "Expired" })
    .in("status", ["Active", "Scheduled"])
    .eq("membership_due", today)
    .in("payment_status", ["Pending", "Partially Paid"])
    .select("*");

  if (err2) {
    throw new HttpError(500, "AUTO_EXPIRE_FAILED", err2.message);
  }

  const { data: startedPlans, error: err3 } = await getSupabaseAdmin()
    .from("members")
    .update({ status: "Active" })
    .eq("status", "Scheduled")
    .lte("membership_start", today)
    .gte("membership_due", today)
    .select("*");

  if (err3) {
    throw new HttpError(500, "AUTO_ACTIVATE_FAILED", err3.message);
  }

  return (expiredPlans ? expiredPlans.length : 0) + (unpaidDues ? unpaidDues.length : 0) + (startedPlans ? startedPlans.length : 0);
}

export async function getMember(memberId: string, ownerUserId: string): Promise<Member> {
  const { data, error } = await getSupabaseAdmin().from("members").select("*").eq("id", memberId).eq("owner_user_id", ownerUserId).single();
  if (error || !data) {
    throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found");
  }
  return mapMember(data as DbMember);
}

export function deriveMembershipStatus(dueDate: string, paymentStatus?: string, currentStatus?: MemberStatus, startDate = todayGymDate()): MemberStatus {
  if (currentStatus === "Deleted" || currentStatus === "Suspended") {
    return currentStatus;
  }
  const today = todayGymDate();
  if (startDate > today) return "Scheduled";
  if (dueDate < today) {
    return "Expired";
  }
  if (dueDate === today && (paymentStatus === "Pending" || paymentStatus === "Partially Paid")) {
    return "Expired";
  }
  return "Active";
}

function normalizePaymentAmounts(input: MemberInput): MemberInput {
  if (input.feesAmount <= 0) {
    return { ...input, paymentStatus: "Paid", partialPaidAmount: 0, balanceAmount: 0 };
  }
  if (input.paymentStatus === "Paid") {
    return { ...input, partialPaidAmount: input.feesAmount, balanceAmount: 0 };
  }
  if (input.paymentStatus === "Pending") {
    return { ...input, partialPaidAmount: 0, balanceAmount: input.feesAmount };
  }
  const collected = Math.min(Math.max(input.partialPaidAmount, 0), input.feesAmount);
  return { ...input, partialPaidAmount: collected, balanceAmount: input.feesAmount - collected };
}

function createReceiptNo(): string {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  return `FW-R-${stamp}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
}

export async function createMember(input: MemberInput, ownerUserId: string, signupId?: string): Promise<Member> {
  const [member] = await createMembers([input], ownerUserId, signupId);
  if (!member) throw new HttpError(500, "MEMBER_CREATE_FAILED", "Unable to create member");
  return member;
}

export async function createMembers(inputs: MemberInput[], ownerUserId: string, signupId: string = crypto.randomUUID()): Promise<Member[]> {
  const dbRows = inputs.map((input) => {
    const normalized = normalizePaymentAmounts(normalizeMembershipDates(input));
    return {
      ...memberInputToDb(normalized),
      initial_payment_method: input.initialPaymentMethod ?? "Cash",
      status: deriveMembershipStatus(normalized.membershipDue, normalized.paymentStatus, undefined, normalized.membershipStart),
    };
  });
  const { data, error } = await getSupabaseAdmin().rpc("create_members_idempotent", {
    p_owner_user_id: ownerUserId,
    p_members: dbRows,
    p_paid_on: todayGymDate(),
    p_receipt_nos: dbRows.map((row) => Number(row.partial_paid_amount) > 0 ? createReceiptNo() : null),
    p_request_id: signupId,
  });
  if (error && /MEMBER_SIGNUP_(REQUEST_REUSED|ALREADY_PROCESSED)/.test(error.message)) {
    throw new HttpError(409, "MEMBER_SIGNUP_ALREADY_PROCESSED", "This signup was already processed. Check the member list before submitting again.");
  }
  if (error || !data || data.length !== inputs.length) {
    throw new HttpError(500, "MEMBERS_CREATE_FAILED", error?.message ?? "Unable to save both couple members");
  }
  return (data as DbMember[]).map(mapMember);
}

export async function updateMember(memberId: string, ownerUserId: string, input: MemberProfileInput): Promise<Member> {
  const { data, error } = await getSupabaseAdmin().from("members")
    .update(memberProfileToDb(input))
    .eq("id", memberId)
    .eq("owner_user_id", ownerUserId)
    .neq("status", "Deleted")
    .select("*").maybeSingle();
  if (error) throw new HttpError(500, "MEMBER_UPDATE_FAILED", "Unable to update member");
  if (!data) {
    const current = await getMember(memberId, ownerUserId);
    if (current.status === "Deleted") throw new HttpError(409, "MEMBER_DELETED", "Deleted members can’t be edited");
    throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found");
  }
  return mapMember(data as DbMember);
}

export async function updatePayment(memberId: string, paymentStatus: PaymentStatus): Promise<Member> {
  void memberId;
  void paymentStatus;
  throw new HttpError(409, "PAYMENT_STATUS_DERIVED", "Payment status follows recorded receipts. Record a receipt to update the balance.");
}

export async function renewMember(memberId: string, ownerUserId: string, membershipStart: string, membershipDue: string, feesAmount: number, planType?: PlanType, paymentStatus: PaymentStatus = "Pending", partialPaidAmount: number = 0, paymentMethod: import("../types/index.js").PaymentMethod = "Cash", idempotencyKey: string = crypto.randomUUID()): Promise<Member> {
  const { data: currentRow, error: currentError } = await getSupabaseAdmin().from("members").select("*").eq("id", memberId).eq("owner_user_id", ownerUserId).single();
  if (currentError || !currentRow) {
    throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found");
  }

  const currentMember = mapMember(currentRow as DbMember);
  const newPlan = planType ?? currentMember.planType;
  const normalizedDates = newPlan === "Custom"
    ? { membershipStart, membershipDue }
    : { membershipStart, membershipDue: calculatePlanDueDate(membershipStart, newPlan) };
  if (normalizedDates.membershipDue < normalizedDates.membershipStart) {
    throw new HttpError(400, "INVALID_MEMBERSHIP_DATES", "Due date must be on or after the start date");
  }

  const paymentInput: MemberInput = { ...currentMember, feesAmount, paymentStatus, partialPaidAmount };
  const normalizedPayment = normalizePaymentAmounts(paymentInput);

  const { data, error } = await getSupabaseAdmin().rpc("renew_member_atomic_idempotent", {
    p_member_id: memberId,
    p_owner_user_id: ownerUserId,
    p_membership_start: normalizedDates.membershipStart,
    p_membership_due: normalizedDates.membershipDue,
    p_fees_amount: feesAmount,
    p_plan_type: newPlan,
    p_payment_status: normalizedPayment.paymentStatus,
    p_partial_paid_amount: normalizedPayment.partialPaidAmount,
    p_balance_amount: normalizedPayment.balanceAmount,
    p_status: deriveMembershipStatus(normalizedDates.membershipDue, normalizedPayment.paymentStatus, undefined, normalizedDates.membershipStart),
    p_receipt_no: normalizedPayment.partialPaidAmount > 0 ? createReceiptNo() : null,
    p_payment_method: paymentMethod,
    p_renewed_on: todayGymDate(),
    p_idempotency_key: idempotencyKey,
  });

  const renewalResult = data as { member?: DbMember } | null;
  const renewedRow = renewalResult?.member;
  if (error || !renewedRow) {
    const message = error?.message ?? "Unable to renew member";
    if (message.includes("MEMBER_NOT_FOUND")) throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found");
    if (message.includes("MEMBER_DELETED")) throw new HttpError(409, "MEMBER_DELETED", "Deleted members cannot be renewed");
    if (message.includes("RENEWAL_ALREADY_SCHEDULED")) throw new HttpError(409, "RENEWAL_ALREADY_SCHEDULED", "A next plan is already scheduled for this member");
    if (message.includes("RENEWAL_ALREADY_RECORDED")) throw new HttpError(409, "RENEWAL_ALREADY_RECORDED", "A renewal already exists for this start date");
    if (message.includes("RENEWAL_REQUEST_KEY_REUSED")) throw new HttpError(409, "RENEWAL_REQUEST_KEY_REUSED", "This renewal request key was already used for different details");
    throw new HttpError(500, "MEMBER_RENEW_FAILED", message);
  }
  return mapMember(renewedRow);
}

export async function suspendMember(memberId: string, ownerUserId: string): Promise<Member> {
  const member = await getMember(memberId, ownerUserId);
  if (member.status === "Deleted") {
    throw new HttpError(409, "MEMBER_DELETED", "Deleted members cannot be suspended or reactivated");
  }
  const nextStatus = member.status === "Suspended"
    ? deriveMembershipStatus(member.membershipDue, member.paymentStatus, undefined, member.membershipStart)
    : "Suspended";
  const query = getSupabaseAdmin().from("members").update({ status: nextStatus }).eq("id", memberId).eq("owner_user_id", ownerUserId);
  const { data, error } = await query.select("*").single();
  if (error || !data) {
    throw new HttpError(500, "MEMBER_SUSPEND_FAILED", error?.message ?? "Unable to suspend member");
  }
  return mapMember(data as DbMember);
}

export async function deleteMember(memberId: string, ownerUserId: string): Promise<Member> {
  const member = await getMember(memberId, ownerUserId);
  if (member.status === "Deleted") return member;
  const query = getSupabaseAdmin().from("members").update({ status: "Deleted" }).eq("id", memberId).eq("owner_user_id", ownerUserId);
  const { data, error } = await query.select("*").single();
  if (error || !data) {
    throw new HttpError(500, "MEMBER_DELETE_FAILED", error?.message ?? "Unable to archive member");
  }
  return mapMember(data as DbMember);
}

