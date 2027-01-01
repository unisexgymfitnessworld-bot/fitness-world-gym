import { HttpError } from "../lib/httpError.js";
import { todayGymDate } from "../lib/gymDate.js";
import { getSupabaseAdmin } from "../lib/supabase.js";

export interface DashboardStats {
  total_members: number;
  active: number;
  expired: number;
  due_this_week: number;
  pending_payments: number;
  new_this_month: number;
}

export interface PaymentReceiptSummaryWindows {
  rangeStart: string | null;
  rangeEnd: string | null;
  currentMonthStart: string;
  currentMonthEnd: string;
  selectedMonthStart: string | null;
  selectedMonthEnd: string | null;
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

function isDateOnly(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validWindow(start: string | null, end: string | null): boolean {
  if (start === null && end === null) return true;
  return isDateOnly(start) && isDateOnly(end) && start < end;
}

export async function getPaymentReceiptSummary(ownerUserId: string, windows: PaymentReceiptSummaryWindows): Promise<PaymentReceiptSummary> {
  if (!validWindow(windows.rangeStart, windows.rangeEnd) || !validWindow(windows.selectedMonthStart, windows.selectedMonthEnd) ||
    !isDateOnly(windows.currentMonthStart) || !isDateOnly(windows.currentMonthEnd) || windows.currentMonthStart >= windows.currentMonthEnd) {
    throw new HttpError(400, "INVALID_PAYMENT_SUMMARY_WINDOW", "Payment summary dates are invalid");
  }

  const { data, error } = await getSupabaseAdmin().rpc("payment_receipt_summary_for_trainer", {
    p_owner_user_id: ownerUserId,
    p_range_start: windows.rangeStart,
    p_range_end: windows.rangeEnd,
    p_current_month_start: windows.currentMonthStart,
    p_current_month_end: windows.currentMonthEnd,
    p_selected_month_start: windows.selectedMonthStart,
    p_selected_month_end: windows.selectedMonthEnd,
  });
  if (error || !data || typeof data !== "object") {
    throw new HttpError(500, "PAYMENT_SUMMARY_FAILED", error?.message ?? "Unable to load payment summary");
  }

  const summary = data as Record<string, unknown>;
  return {
    allTimeCollectedAmount: Number(summary.allTimeCollectedAmount ?? 0),
    thisMonthCollectedAmount: Number(summary.thisMonthCollectedAmount ?? 0),
    rangeCollectedAmount: Number(summary.rangeCollectedAmount ?? 0),
    rangeMemberIds: Array.isArray(summary.rangeMemberIds) ? summary.rangeMemberIds.map(String) : [],
    activityMemberCount: Number(summary.activityMemberCount ?? 0),
    activityMemberIds: Array.isArray(summary.activityMemberIds) ? summary.activityMemberIds.map(String) : [],
    rangeNewMemberCount: Number(summary.rangeNewMemberCount ?? 0),
    rangeRenewalCount: Number(summary.rangeRenewalCount ?? 0),
    currentMonthActivityMemberCount: Number(summary.currentMonthActivityMemberCount ?? 0),
    currentMonthNewMemberCount: Number(summary.currentMonthNewMemberCount ?? 0),
    currentMonthRenewalCount: Number(summary.currentMonthRenewalCount ?? 0),
    monthCollectedAmount: Number(summary.monthCollectedAmount ?? 0),
    monthReceiptCount: Number(summary.monthReceiptCount ?? 0),
    monthMemberCount: Number(summary.monthMemberCount ?? 0),
  };
}

async function countMembers(filters: Record<string, string>, ownerUserId: string, excludeDeleted = false): Promise<number> {
  let query = getSupabaseAdmin().from("members").select("id", { count: "exact", head: true });
  query = query.eq("owner_user_id", ownerUserId);
  if (excludeDeleted) query = query.neq("status", "Deleted");
  Object.entries(filters).forEach(([key, value]) => {
    query = query.eq(key, value);
  });
  const { count, error } = await query;
  if (error) {
    throw new HttpError(500, "DASHBOARD_COUNT_FAILED", error.message);
  }
  return count ?? 0;
}

export async function getDashboardStats(ownerUserId: string): Promise<DashboardStats> {
  const today = todayGymDate();
  const weekEnd = todayGymDate(new Date(Date.now() + 7 * 86_400_000));
  const monthStart = `${today.slice(0, 8)}01`;

  const [total, active, expired, pending, partiallyPaid] = await Promise.all([
    countMembers({}, ownerUserId, true),
    countMembers({ status: "Active" }, ownerUserId),
    countMembers({ status: "Expired" }, ownerUserId),
    countMembers({ payment_status: "Pending" }, ownerUserId, true),
    countMembers({ payment_status: "Partially Paid" }, ownerUserId, true),
  ]);

  const { count: dueCount, error: dueError } = await getSupabaseAdmin()
    .from("members")
    .select("id", { count: "exact", head: true })
    .eq("owner_user_id", ownerUserId)
    .eq("status", "Active")
    .gte("membership_due", today)
    .lte("membership_due", weekEnd);

  if (dueError) {
    throw new HttpError(500, "DASHBOARD_DUE_FAILED", dueError.message);
  }

  const { count: newCount, error: newError } = await getSupabaseAdmin().from("members").select("id", { count: "exact", head: true }).eq("owner_user_id", ownerUserId).neq("status", "Deleted").gte("created_at", monthStart);
  if (newError) {
    throw new HttpError(500, "DASHBOARD_NEW_FAILED", newError.message);
  }

  return {
    total_members: total,
    active,
    expired,
    due_this_week: dueCount ?? 0,
    pending_payments: pending + partiallyPaid,
    new_this_month: newCount ?? 0,
  };
}
