import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTodayFollowUps, getFollowUpDateLabel } from "./followUps";
import type { Member } from "../types";

function makeMember(overrides: Partial<Member> = {}): Member {
  return {
    id: "member-1",
    regNo: "FW-001",
    name: "Arun Kumar",
    phone: "9876543210",
    age: 30,
    gender: "Other",
    joinDate: "2026-12-01",
    weightKg: 80,
    heightCm: 180,
    bmi: 24.69,
    goal: "General Fitness",
    planType: "1 Month",
    membershipStart: "2026-12-01",
    membershipDue: "2027-01-01",
    feesAmount: 1000,
    paymentStatus: "Partially Paid",
    status: "Active",
    smsSent3days: false,
    smsReminderOptIn: false,
    whatsappReminderOptIn: false,
    trainingType: "General",
    address: "",
    partialPaidAmount: 300,
    openingBalanceAmount: 0,
    balanceAmount: 700,
    createdAt: "2026-12-01T04:00:00.000Z",
    updatedAt: "2026-12-01T04:00:00.000Z",
    ...overrides,
  };
}

describe("trainer payment follow-ups", () => {
  it("shows a balance label instead of misrepresenting membership expiry as a payment date", () => {
    const member = makeMember({ membershipDue: "2027-01-01" });
    assert.equal(getFollowUpDateLabel("partial", member), "Balance follow-up");
    assert.equal(getFollowUpDateLabel("payment", member), "Balance follow-up");
  });

  it("keeps expiry and open-balance actions visible separately for an expired member", () => {
    const member = makeMember({
      paymentStatus: "Paid",
      status: "Expired",
      membershipDue: "2026-12-17",
      partialPaidAmount: 1000,
      balanceAmount: 250,
      openingBalanceAmount: 250,
    });
    const items = buildTodayFollowUps([member], [], new Date("2026-12-18T08:00:00.000Z"));
    const [expiredItem, balanceItem] = items;

    assert.deepEqual(items.map((item) => item.kind), ["expired", "partial"]);
    assert.ok(expiredItem);
    assert.ok(balanceItem);
    assert.equal(expiredItem.template, "expired-plan");
    assert.equal(balanceItem.template, "partial-payment");
    assert.equal(balanceItem.detail, "₹250 remains to collect.");
    assert.equal(getFollowUpDateLabel(expiredItem.kind, member), "17 Dec 2026");
    assert.equal(getFollowUpDateLabel(balanceItem.kind, member), "Balance follow-up");
  });

  it("keeps a suspended member's balance visible without a renewal or check-in prompt", () => {
    const member = makeMember({ status: "Suspended", membershipDue: "2026-12-01" });
    assert.deepEqual(buildTodayFollowUps([member], [], new Date("2026-12-18T08:00:00.000Z")).map((item) => item.kind), ["partial"]);
  });

  it("recognizes an elapsed plan even before its stored status is refreshed", () => {
    const member = makeMember({ status: "Active", paymentStatus: "Paid", partialPaidAmount: 1000, balanceAmount: 0, membershipDue: "2026-12-17" });
    const items = buildTodayFollowUps([member], [], new Date("2026-12-18T08:00:00.000Z"));
    assert.ok(items.some((item) => item.kind === "expired"));
  });
});
