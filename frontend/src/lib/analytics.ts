import { addMonths, endOfMonth, format, isWithinInterval, parseISO, startOfMonth, subMonths } from "date-fns";
import type { Member, PaymentReceipt, RenewalHistoryEntry } from "../types";
import { todayISO } from "./utils";

export type AnalyticsRange = "1m" | "2m" | "all";

export interface PaymentSummaryWindows {
  rangeStart: string | null;
  rangeEnd: string | null;
  currentMonthStart: string;
  currentMonthEnd: string;
  selectedMonthStart: string | null;
  selectedMonthEnd: string | null;
}

export function getPaymentSummaryWindows(range: AnalyticsRange, month: string, now = new Date()): PaymentSummaryWindows {
  const businessNow = parseISO(todayISO(now));
  const currentMonthStartDate = startOfMonth(businessNow);
  const currentMonthEndDate = addMonths(currentMonthStartDate, 1);
  const rangeStartDate = range === "all"
    ? null
    : range === "1m"
      ? currentMonthStartDate
      : startOfMonth(subMonths(businessNow, 1));
  const selectedMonthIsValid = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  const selectedMonthStartDate = selectedMonthIsValid ? parseISO(`${month}-01`) : null;
  const selectedMonthEndDate = selectedMonthStartDate ? addMonths(selectedMonthStartDate, 1) : null;
  const asDate = (date: Date | null) => date ? format(date, "yyyy-MM-dd") : null;

  return {
    rangeStart: asDate(rangeStartDate),
    rangeEnd: rangeStartDate ? format(currentMonthEndDate, "yyyy-MM-dd") : null,
    currentMonthStart: format(currentMonthStartDate, "yyyy-MM-dd"),
    currentMonthEnd: format(currentMonthEndDate, "yyyy-MM-dd"),
    selectedMonthStart: asDate(selectedMonthStartDate),
    selectedMonthEnd: asDate(selectedMonthEndDate),
  };
}

export interface PeriodAnalytics {
  label: string;
  memberCount: number;
  activeCount: number;
  newMembers: number;
  renewals: number;
  coupleMembers: number;
  expectedAmount: number;
  collectedAmount: number;
  pendingAmount: number;
  pendingMembers: number;
}

export interface DashboardAnalytics {
  thisMonth: PeriodAnalytics;
  lastTwoMonths: PeriodAnalytics;
  allTime: PeriodAnalytics;
}

export interface MemberActivitySummary {
  memberCount: number;
  newMembers: number;
  renewals: number;
  memberIds: string[];
}

function safeAmount(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Number(value)) : 0;
}

export function splitAmountForCouple(amount: number): [number, number] {
  const normalized = safeAmount(amount);
  const first = Math.ceil(normalized / 2);
  return [first, normalized - first];
}

export function getMemberActivitySummary(
  members: Member[],
  renewalHistory: RenewalHistoryEntry[],
  range: AnalyticsRange,
  now = new Date(),
): MemberActivitySummary {
  const visibleMembers = members.filter((member) => member.status !== "Deleted");
  const visibleMemberIds = new Set(visibleMembers.map((member) => member.id));
  const businessNow = parseISO(todayISO(now));
  const rangeStart = range === "all"
    ? null
    : startOfMonth(range === "1m" ? businessNow : subMonths(businessNow, 1));
  const rangeEnd = rangeStart ? addMonths(startOfMonth(businessNow), 1) : null;
  const startKey = rangeStart ? format(rangeStart, "yyyy-MM-dd") : null;
  const endKey = rangeEnd ? format(rangeEnd, "yyyy-MM-dd") : null;
  const isInRange = (value: string) => {
    if (!startKey || !endKey) return true;
    const date = value.slice(0, 10);
    return date >= startKey && date < endKey;
  };

  const newMemberIds = new Set(visibleMembers
    .filter((member) => isInRange(member.joinDate))
    .map((member) => member.id));
  const renewalEvents = renewalHistory.filter((entry) => visibleMemberIds.has(entry.memberId) && isInRange(entry.renewedOn));
  const activityMemberIds = new Set(newMemberIds);
  renewalEvents.forEach((entry) => activityMemberIds.add(entry.memberId));

  return {
    memberCount: range === "all" ? visibleMemberIds.size : activityMemberIds.size,
    newMembers: range === "all" ? visibleMemberIds.size : newMemberIds.size,
    renewals: renewalEvents.length,
    memberIds: Array.from(range === "all" ? visibleMemberIds : activityMemberIds),
  };
}

export function getMemberPendingAmount(member: Pick<Member, "feesAmount" | "paymentStatus" | "partialPaidAmount" | "balanceAmount">): number {
  const recordedBalance = safeAmount(member.balanceAmount);
  if (member.paymentStatus === "Pending") {
    return Math.max(recordedBalance, safeAmount(member.feesAmount));
  }
  if (member.paymentStatus === "Partially Paid") {
    return Math.max(recordedBalance, safeAmount(member.feesAmount) - safeAmount(member.partialPaidAmount));
  }
  // A paid current cycle may still have an older balance carried forward.
  return recordedBalance;
}

export function summarizePeriod(label: string, members: Member[], collectedAmount: number): PeriodAnalytics {
  const expectedAmount = members.reduce((total, member) => total + safeAmount(member.feesAmount), 0);
  const amountCollected = safeAmount(collectedAmount);
  const pendingAmount = members.reduce((total, member) => total + getMemberPendingAmount(member), 0);
  const pendingMembers = members.filter((member) => getMemberPendingAmount(member) > 0).length;

  return {
    label,
    memberCount: members.length,
    activeCount: members.filter((member) => member.status === "Active").length,
    newMembers: members.filter((member) => member.joinDate === member.membershipStart).length,
    renewals: members.filter((member) => member.joinDate !== member.membershipStart).length,
    coupleMembers: members.filter((member) => member.trainingType === "Couple").length,
    expectedAmount,
    collectedAmount: amountCollected,
    pendingAmount,
    pendingMembers,
  };
}

function receiptTotal(receipts: PaymentReceipt[], start?: Date, end?: Date): number {
  return receipts.reduce((total, receipt) => {
    const paidOn = parseISO(receipt.paidOn);
    return (!start || paidOn >= start) && (!end || paidOn <= end)
      ? total + safeAmount(receipt.amount)
      : total;
  }, 0);
}

export function getMembersForAnalyticsRange(
  members: Member[],
  range: AnalyticsRange,
  now = new Date(),
  renewalHistory: RenewalHistoryEntry[] = [],
): Member[] {
  const memberIds = new Set(getMemberActivitySummary(members, renewalHistory, range, now).memberIds);
  return members.filter((member) => memberIds.has(member.id));
}

export function getReceiptMemberIdsForAnalyticsRange(receipts: PaymentReceipt[], range: AnalyticsRange, now = new Date()): Set<string> {
  now = parseISO(todayISO(now));
  if (range === "all") {
    return new Set(receipts.map((receipt) => receipt.memberId));
  }

  const end = endOfMonth(now);
  const start = range === "1m" ? startOfMonth(now) : startOfMonth(subMonths(now, 1));
  return new Set(receipts
    .filter((receipt) => isWithinInterval(parseISO(receipt.paidOn), { start, end }))
    .map((receipt) => receipt.memberId));
}

export function summarizeAnalyticsRange(
  members: Member[],
  range: AnalyticsRange,
  receipts: PaymentReceipt[] = [],
  now = new Date(),
  renewalHistory: RenewalHistoryEntry[] = [],
): PeriodAnalytics {
  now = parseISO(todayISO(now));
  const label = range === "1m" ? "This Month" : range === "2m" ? "Last 2 Months" : "All Time";
  const currentMonthEnd = endOfMonth(now);
  const periodStart = range === "1m" ? startOfMonth(now) : startOfMonth(subMonths(now, 1));
  const collected = range === "all" ? receiptTotal(receipts) : receiptTotal(receipts, periodStart, currentMonthEnd);
  const activity = getMemberActivitySummary(members, renewalHistory, range, now);
  const period = summarizePeriod(label, getMembersForAnalyticsRange(members, range, now, renewalHistory), collected);
  return { ...period, memberCount: activity.memberCount, newMembers: activity.newMembers, renewals: activity.renewals };
}

export function summarizeMemberAnalytics(
  members: Member[],
  receipts: PaymentReceipt[] = [],
  now = new Date(),
  renewalHistory: RenewalHistoryEntry[] = [],
): DashboardAnalytics {
  now = parseISO(todayISO(now));
  const nonDeleted = members.filter((member) => member.status !== "Deleted");
  const currentMonthStart = startOfMonth(now);
  const currentMonthEnd = endOfMonth(now);
  const lastTwoMonthsStart = startOfMonth(subMonths(now, 1));
  const thisMonthActivity = getMemberActivitySummary(nonDeleted, renewalHistory, "1m", now);
  const twoMonthActivity = getMemberActivitySummary(nonDeleted, renewalHistory, "2m", now);
  const allTimeActivity = getMemberActivitySummary(nonDeleted, renewalHistory, "all", now);
  const thisMonthMembers = getMembersForAnalyticsRange(nonDeleted, "1m", now, renewalHistory);
  const lastTwoMonthsMembers = getMembersForAnalyticsRange(nonDeleted, "2m", now, renewalHistory);
  const withActivity = (period: PeriodAnalytics, activity: MemberActivitySummary): PeriodAnalytics => ({
    ...period,
    memberCount: activity.memberCount,
    newMembers: activity.newMembers,
    renewals: activity.renewals,
  });

  return {
    thisMonth: withActivity(summarizePeriod("This Month", thisMonthMembers, receiptTotal(receipts, currentMonthStart, currentMonthEnd)), thisMonthActivity),
    lastTwoMonths: withActivity(summarizePeriod("Last 2 Months", lastTwoMonthsMembers, receiptTotal(receipts, lastTwoMonthsStart, currentMonthEnd)), twoMonthActivity),
    allTime: withActivity(summarizePeriod("All Time", nonDeleted, receiptTotal(receipts)), allTimeActivity),
  };
}
