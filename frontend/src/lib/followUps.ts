import { differenceInCalendarDays, parseISO } from "date-fns";
import { getMemberPendingAmount } from "./analytics";
import { daysUntil, formatCurrency, formatDisplayDate, getDisplayMemberStatus, getMemberActionDueDate, isPlanLessThanOneMonth, todayISO } from "./utils";
import type { AttendanceEntry, Member } from "../types";
import type { MessageTemplateId } from "./messageTemplates";

export type FollowUpKind = "payment" | "partial" | "renewal" | "expired" | "inactive";

export interface FollowUpItem {
  id: string;
  member: Member;
  kind: FollowUpKind;
  title: string;
  detail: string;
  badge: string;
  template: MessageTemplateId;
  priority: number;
}

type FollowUpDateMember = Pick<Member, "membershipStart" | "membershipDue" | "paymentStatus" | "planType" | "status">;

export function getFollowUpDateLabel(kind: FollowUpKind, member: FollowUpDateMember): string {
  if (kind === "payment" || kind === "partial") return "Balance follow-up";
  return formatDisplayDate(getMemberActionDueDate(member));
}

export function buildTodayFollowUps(members: Member[], attendance: AttendanceEntry[], now = new Date()): FollowUpItem[] {
  const lastVisits = new Map<string, string>();
  attendance.forEach((entry) => {
    const latest = lastVisits.get(entry.memberId);
    if (!latest || entry.visitDate > latest) lastVisits.set(entry.memberId, entry.visitDate);
  });
  const businessToday = parseISO(todayISO(now));
  const items: FollowUpItem[] = [];

  members.forEach((member) => {
    if (member.status === "Deleted") return;

    const displayStatus = getDisplayMemberStatus(member, now);

    const dueDate = getMemberActionDueDate(member);
    const dueInDays = daysUntil(dueDate, now);
    const pendingAmount = getMemberPendingAmount(member);
    const isShortTerm = isPlanLessThanOneMonth(member);

    // An expired member can still owe money. Keep both actions visible to the trainer.
    if (displayStatus === "Expired") {
      items.push({
        id: `${member.id}-expired`,
        member,
        kind: "expired",
        title: "Expired plan",
        detail: "Check whether they’re renewing before their next visit.",
        badge: "Expired",
        template: "expired-plan",
        priority: 1,
      });
    }

    if (pendingAmount > 0) {
      const isBalanceFollowUp = member.paymentStatus !== "Pending";
      items.push({
        id: `${member.id}-balance`,
        member,
        kind: isBalanceFollowUp ? "partial" : "payment",
        title: isBalanceFollowUp ? "Balance still due" : "Payment pending",
        detail: `${formatCurrency(pendingAmount)} remains to collect.`,
        badge: "Collect",
        template: isBalanceFollowUp ? "partial-payment" : "pending-payment",
        priority: 2,
      });
    }

    if (displayStatus === "Active" && !isShortTerm && dueInDays >= 0 && dueInDays <= 3) {
      items.push({
        id: `${member.id}-renewal`,
        member,
        kind: "renewal",
        title: "Renewal due soon",
        detail: dueInDays === 0 ? "Renewal is due today." : `Renewal due in ${dueInDays} days.`,
        badge: `${dueInDays}d`,
        template: "renewal-due",
        priority: 3,
      });
    }

    if (displayStatus === "Active") {
      const lastVisit = lastVisits.get(member.id) ?? member.membershipStart;
      const inactiveDays = differenceInCalendarDays(businessToday, parseISO(lastVisit));
      if (inactiveDays >= 7) {
        items.push({
          id: `${member.id}-inactive`,
          member,
          kind: "inactive",
          title: "No recent check-in",
          detail: `${inactiveDays} days since their last visit.`,
          badge: "Inactive",
          template: "inactive-member",
          priority: 4,
        });
      }
    }
  });

  return items.sort((a, b) => a.priority - b.priority || a.member.regNo.localeCompare(b.member.regNo));
}
