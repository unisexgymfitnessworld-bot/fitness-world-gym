import { addDays, addMonths, differenceInCalendarDays, format, isAfter, isWithinInterval, parseISO } from "date-fns";
import type { Member, MemberInput, MemberStatus, PlanType } from "../types";

const GYM_TIME_ZONE = "Asia/Kolkata";
const gymDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: GYM_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
});
let cachedMinute: number | undefined;
let cachedGymDate = "";

export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}

export function todayISO(now = new Date()): string {
  // The business date is constant within a minute in Asia/Kolkata. Reusing it
  // avoids constructing an Intl formatter for every member on mobile.
  const minute = Math.floor(now.getTime() / 60_000);
  if (minute === cachedMinute) return cachedGymDate;
  const parts = gymDateFormatter.formatToParts(now);
  const part = (type: "year" | "month" | "day") => parts.find((entry) => entry.type === type)?.value ?? "";
  cachedMinute = minute;
  cachedGymDate = `${part("year")}-${part("month")}-${part("day")}`;
  return cachedGymDate;
}

export function formatDisplayDate(value: string): string {
  return format(parseISO(value), "dd MMM yyyy");
}

export function daysUntil(value: string, now = new Date()): number {
  return differenceInCalendarDays(parseISO(value), parseISO(todayISO(now)));
}

export function calculateBmi(weightKg: number, heightCm: number): number {
  if (weightKg <= 0 || heightCm <= 0) {
    return 0;
  }
  const heightM = heightCm / 100;
  return Number((weightKg / (heightM * heightM)).toFixed(2));
}

export function calculateDueDate(startDate: string, planType: PlanType): string {
  const start = parseISO(startDate);
  switch (planType) {
    case "1 Month":
      return format(addMonths(start, 1), "yyyy-MM-dd");
    case "2 Months":
      return format(addMonths(start, 2), "yyyy-MM-dd");
    case "3 Months":
      return format(addMonths(start, 3), "yyyy-MM-dd");
    case "6 Months":
      return format(addMonths(start, 6), "yyyy-MM-dd");
    case "1 Year":
      return format(addMonths(start, 12), "yyyy-MM-dd");
    case "Custom":
      return format(addMonths(start, 1), "yyyy-MM-dd");
  }
}

export function calculateRenewalDueDate(
  startDate: string,
  planType: PlanType,
  previousMembership?: Pick<Member, "membershipStart" | "membershipDue">,
): string {
  if (planType !== "Custom" || !previousMembership) {
    return calculateDueDate(startDate, planType);
  }
  const existingDuration = differenceInCalendarDays(parseISO(previousMembership.membershipDue), parseISO(previousMembership.membershipStart));
  return format(addDays(parseISO(startDate), Math.max(existingDuration, 1)), "yyyy-MM-dd");
}

export function getMembershipStatus(dueDate: string, paymentStatus?: string, startDate = todayISO()): MemberStatus {
  const today = todayISO();
  if (startDate > today) {
    return "Scheduled";
  }
  if (dueDate < today) {
    return "Expired";
  }
  if (dueDate === today && (paymentStatus === "Pending" || paymentStatus === "Partially Paid")) {
    return "Expired";
  }
  return "Active";
}

type DisplayStatusMember = Pick<Member, "status" | "membershipDue" | "paymentStatus">
  & Partial<Pick<Member, "membershipStart" | "previousAccessUntil">>;

export function getDisplayMemberStatus(member: DisplayStatusMember, now = new Date()): MemberStatus {
  const today = todayISO(now);
  if (member.status === "Scheduled") {
    if (!member.membershipStart) return "Scheduled";
    if (today < member.membershipStart) {
      return member.previousAccessUntil && today <= member.previousAccessUntil ? "Active" : "Scheduled";
    }
  } else if (member.status !== "Active") {
    return member.status;
  }
  const isDueTodayOrPast = member.membershipDue <= today;
  const isUnpaid = member.paymentStatus === "Pending" || member.paymentStatus === "Partially Paid";
  if ((isDueTodayOrPast && isUnpaid) || member.membershipDue < today) {
    return "Expired";
  }
  return "Active";
}

export function openQrPreviewWindow(qrImage: string, title = "WhatsApp Pairing QR Code"): boolean {
  if (!qrImage.startsWith("data:image/")) {
    return false;
  }
  const safeTitle = title
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const safeSrc = qrImage.replace(/"/g, "&quot;");
  const previewWindow = window.open("", "_blank");
  if (!previewWindow) {
    return false;
  }
  previewWindow.opener = null;
  previewWindow.document.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>${safeTitle}</title>
    <style>
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #090a16; color: #fff; font-family: system-ui, -apple-system, sans-serif; }
      .card { text-align: center; padding: 24px; border-radius: 16px; background: #ffffff; color: #111827; box-shadow: 0 24px 60px rgba(0,0,0,0.35); }
      img { display: block; width: 320px; height: 320px; max-width: 80vw; max-height: 80vw; object-fit: contain; }
      p { margin: 12px 0 0; font-size: 13px; font-weight: 700; color: #475569; }
    </style>
  </head>
  <body>
    <div class="card">
      <img src="${safeSrc}" alt="${safeTitle}" />
      <p>Scan with WhatsApp Linked Devices</p>
    </div>
  </body>
</html>`);
  previewWindow.document.close();
  return true;
}

export function normalizePaymentAmounts(
  feesAmount: number,
  paymentStatus: MemberInput["paymentStatus"],
  partialPaidAmount: number,
): Pick<MemberInput, "paymentStatus" | "partialPaidAmount" | "balanceAmount"> {
  const fees = Math.max(0, Number.isFinite(feesAmount) ? feesAmount : 0);
  if (fees === 0 || paymentStatus === "Paid") {
    return { paymentStatus: "Paid", partialPaidAmount: fees, balanceAmount: 0 };
  }
  if (paymentStatus === "Pending") {
    return { paymentStatus: "Pending", partialPaidAmount: 0, balanceAmount: fees };
  }
  const collected = Math.min(Math.max(0, Number.isFinite(partialPaidAmount) ? partialPaidAmount : 0), fees);
  if (collected === 0) {
    return { paymentStatus: "Pending", partialPaidAmount: 0, balanceAmount: fees };
  }
  if (collected >= fees) {
    return { paymentStatus: "Paid", partialPaidAmount: fees, balanceAmount: 0 };
  }
  return { paymentStatus: "Partially Paid", partialPaidAmount: collected, balanceAmount: fees - collected };
}

type DueAwareMember = Pick<Member, "membershipStart" | "membershipDue" | "paymentStatus" | "planType" | "status">;

export function isPlanLongTerm(planType: PlanType, membershipStart?: string, membershipDue?: string): boolean {
  if (planType !== "Custom") {
    return getPlanDurationMonths(planType) > 1;
  }
  if (membershipStart && membershipDue) {
    const days = differenceInCalendarDays(parseISO(membershipDue), parseISO(membershipStart));
    return days > 31;
  }
  return false;
}

export function isPlanLessThanOneMonth(member: DueAwareMember): boolean {
  if (member.planType !== "Custom") {
    return false;
  }
  if (member.membershipStart && member.membershipDue) {
    const days = differenceInCalendarDays(parseISO(member.membershipDue), parseISO(member.membershipStart));
    return days < 30;
  }
  return false;
}

export function getMemberActionDueDate(member: DueAwareMember, now = new Date()): string {
  void now;
  return member.membershipDue;
}

export function getMemberDueKind(member: DueAwareMember, now = new Date()): "Renewal" | "Plan End" {
  void now;
  return member.planType === "Custom" ? "Plan End" : "Renewal";
}

export function getMemberDueDatesForMonth(member: DueAwareMember, selectedYear: number, selectedMonth: number): string[] {
  if (isPlanLessThanOneMonth(member)) {
    return [];
  }
  const monthStart = new Date(selectedYear, selectedMonth, 1);
  const monthEnd = new Date(selectedYear, selectedMonth + 1, 0, 23, 59, 59);
  const due = parseISO(member.membershipDue);
  return isWithinInterval(due, { start: monthStart, end: monthEnd }) ? [member.membershipDue] : [];
}

export function getDueTone(member: DueAwareMember): "expired" | "due" | "healthy" | "suspended" {
  if (member.status === "Suspended") {
    return "suspended";
  }
  const remaining = daysUntil(member.membershipDue);
  if (remaining < 0) {
    return "expired";
  }
  if (remaining <= 3) {
    return "due";
  }
  return "healthy";
}

export function getPlanDurationMonths(planType: PlanType): number {
  switch (planType) {
    case "1 Month":
      return 1;
    case "2 Months":
      return 2;
    case "3 Months":
      return 3;
    case "6 Months":
      return 6;
    case "1 Year":
      return 12;
    case "Custom":
      return 0; // Needs to be calculated from dates
  }
}

export function getPlanDurationLabel(planType: PlanType): string {
  switch (planType) {
    case "1 Month":
      return "1 calendar month";
    case "2 Months":
      return "2 calendar months";
    case "3 Months":
      return "3 calendar months";
    case "6 Months":
      return "6 calendar months";
    case "1 Year":
      return "12 calendar months";
    case "Custom":
      return "manual end date";
  }
}

export function createPlanDueSummary(startDate: string, planType: PlanType, customDueDate?: string): string {
  const dueDate = planType === "Custom" && customDueDate ? customDueDate : calculateDueDate(startDate, planType);
  if (planType === "Custom") {
    return `Custom plan uses the manual end date: ${formatDisplayDate(dueDate)}.`;
  }
  return `${planType} plan runs for ${getPlanDurationLabel(planType)} and ends on ${formatDisplayDate(dueDate)}. Payment status tracks the plan fee balance separately.`;
}

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

export function formatPhone(value: string): string {
  return value.replace(/^(\d{5})(\d{5})$/, "$1 $2");
}

export function normalizePhone(value: string): string {
  return value.replace(/\D/g, "").slice(0, 10);
}

export function registrationNumberValue(regNo: string): number {
  const parsed = Number(regNo.replace(/\D/g, ""));
  return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

export function compareRegistrationNumbers(a: string, b: string): number {
  const numeric = registrationNumberValue(a) - registrationNumberValue(b);
  return numeric === 0 ? a.localeCompare(b) : numeric;
}

export function createWhatsAppLink(member: Pick<Member, "name" | "phone"> & DueAwareMember): string {
  const dueDate = getMemberActionDueDate(member);
  const dueKind = getMemberDueKind(member);
  const text = `Hi ${member.name}, your Fitness World ${dueKind.toLowerCase()} date is ${formatDisplayDate(dueDate)}. Payment status: ${member.paymentStatus}. - Fitness World`;
  return `https://wa.me/91${member.phone}?text=${encodeURIComponent(text)}`;
}

export function createReminderMessage(member: Pick<Member, "name"> & DueAwareMember): string {
  const dueDate = getMemberActionDueDate(member);
  const dueKind = getMemberDueKind(member);
  return `Hi ${member.name}, your Fitness World ${dueKind.toLowerCase()} is on ${formatDisplayDate(dueDate)}. Please renew to continue smoothly. - Fitness World`;
}

export function initials(name: string): string {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function nextRegNo(members: Array<Pick<Member, "regNo">>): string {
  const max = members.reduce((current, member) => {
    const parsed = Number(member.regNo.replace("FW-", ""));
    return Number.isFinite(parsed) ? Math.max(current, parsed) : current;
  }, 0);
  return `FW-${String(max + 1).padStart(3, "0")}`;
}

export function toMember(input: MemberInput, members: Array<Pick<Member, "regNo">>): Member {
  const now = new Date().toISOString();
  const payment = normalizePaymentAmounts(input.feesAmount, input.paymentStatus, input.partialPaidAmount);
  return {
    ...input,
    ...payment,
    id: crypto.randomUUID(),
    regNo: nextRegNo(members),
    bmi: calculateBmi(input.weightKg, input.heightCm),
    openingBalanceAmount: 0,
    status: getMembershipStatus(input.membershipDue, input.paymentStatus, input.membershipStart),
    smsSent3days: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function calculateNextRenewalStart(member: DueAwareMember): string {
  const today = todayISO();
  if (member.status === "Active" && member.membershipDue >= today) {
    try {
      const nextDay = addDays(parseISO(member.membershipDue), 1);
      return format(nextDay, "yyyy-MM-dd");
    } catch (err) {
      console.error(err);
    }
  }
  return today;
}
