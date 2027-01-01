import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getMemberActivitySummary, getMemberPendingAmount, getMembersForAnalyticsRange, getPaymentSummaryWindows, splitAmountForCouple, summarizeMemberAnalytics } from "./analytics";
import type { Member, PaymentReceipt, RenewalHistoryEntry } from "../types";

function member(overrides: Partial<Member> = {}): Member {
  return { id: "m-1", status: "Active", joinDate: "2026-11-05", membershipStart: "2026-11-05",
    membershipDue: "2026-12-05", feesAmount: 1000, paymentStatus: "Paid", partialPaidAmount: 1000,
    balanceAmount: 0, trainingType: "General", ...overrides } as Member;
}

function receipt(overrides: Partial<PaymentReceipt> = {}): PaymentReceipt {
  return { id: "r-1", memberId: "m-1", amount: 1000, paidOn: "2026-11-10", ...overrides } as PaymentReceipt;
}

describe("gym analytics", () => {
  const now = new Date(2026, 10, 15);
  it("uses calendar month boundaries for reporting", () => {
    assert.deepEqual(getPaymentSummaryWindows("2m", "2026-10", now), {
      rangeStart: "2026-10-01", rangeEnd: "2026-12-01", currentMonthStart: "2026-11-01",
      currentMonthEnd: "2026-12-01", selectedMonthStart: "2026-10-01", selectedMonthEnd: "2026-11-01",
    });
  });
  it("counts distinct member activity and excludes deleted records", () => {
    const members = [member(), member({ id: "old", joinDate: "2026-06-01" }), member({ id: "gone", status: "Deleted" })];
    const renewals = [{ memberId: "old", renewedOn: "2026-11-02" }, { memberId: "gone", renewedOn: "2026-11-03" }] as RenewalHistoryEntry[];
    assert.deepEqual(getMemberActivitySummary(members, renewals, "1m", now),
      { memberCount: 2, newMembers: 1, renewals: 1, memberIds: ["m-1", "old"] });
    assert.equal(getMembersForAnalyticsRange(members, "1m", now, renewals).length, 2);
  });
  it("uses recorded receipts for collections and preserves carried balances", () => {
    const debtor = member({ paymentStatus: "Partially Paid", partialPaidAmount: 400, balanceAmount: 600 });
    assert.equal(getMemberPendingAmount(debtor), 600);
    assert.equal(getMemberPendingAmount(member({ balanceAmount: 200 })), 200);
    const summary = summarizeMemberAnalytics([debtor], [receipt(), receipt({ paidOn: "2026-10-10", amount: 400 })], now);
    assert.equal(summary.thisMonth.collectedAmount, 1000);
    assert.equal(summary.lastTwoMonths.collectedAmount, 1400);
    assert.equal(summary.allTime.pendingAmount, 600);
  });
  it("splits odd couple fees without losing a rupee", () => assert.deepEqual(splitAmountForCouple(1001), [501, 500]));
});
