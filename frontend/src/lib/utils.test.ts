import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getDisplayMemberStatus } from "./utils";

describe("display member status helper", () => {
  const now = new Date("2026-12-18T08:00:00.000Z"); // 2026-12-18 IST

  it("marks active unpaid plans ending today or overdue plans as Expired across mobile and desktop views", () => {
    assert.equal(
      getDisplayMemberStatus({ status: "Active", membershipDue: "2026-12-18", paymentStatus: "Pending" }, now),
      "Expired",
    );
    assert.equal(
      getDisplayMemberStatus({ status: "Active", membershipDue: "2026-12-18", paymentStatus: "Partially Paid" }, now),
      "Expired",
    );
    assert.equal(
      getDisplayMemberStatus({ status: "Active", membershipDue: "2026-12-17", paymentStatus: "Paid" }, now),
      "Expired",
    );
    assert.equal(
      getDisplayMemberStatus({ status: "Active", membershipDue: "2026-12-18", paymentStatus: "Paid" }, now),
      "Active",
    );
  });

  it("preserves Scheduled, Suspended, and Deleted statuses", () => {
    assert.equal(
      getDisplayMemberStatus({ status: "Scheduled", membershipDue: "2027-01-18", paymentStatus: "Pending" }, now),
      "Scheduled",
    );
    assert.equal(
      getDisplayMemberStatus({ status: "Suspended", membershipDue: "2026-12-10", paymentStatus: "Pending" }, now),
      "Suspended",
    );
    assert.equal(
      getDisplayMemberStatus({ status: "Deleted", membershipDue: "2026-12-10", paymentStatus: "Pending" }, now),
      "Deleted",
    );
  });

  it("separates prior-plan access from a booked renewal and uses the new plan once it starts", () => {
    const renewal = {
      status: "Scheduled", membershipStart: "2026-12-20", membershipDue: "2027-01-20",
      paymentStatus: "Pending", previousAccessUntil: "2026-12-18",
    } as const;
    assert.equal(getDisplayMemberStatus(renewal, now), "Active");
    assert.equal(getDisplayMemberStatus(renewal, new Date("2026-12-19T08:00:00Z")), "Scheduled");
    assert.equal(getDisplayMemberStatus(renewal, new Date("2026-12-20T08:00:00Z")), "Active");
    assert.equal(getDisplayMemberStatus(renewal, new Date("2027-01-20T08:00:00Z")), "Expired");
  });
});

