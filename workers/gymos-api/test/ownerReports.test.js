import assert from "node:assert/strict";
import test from "node:test";
import {
  currentMonthStartInIndia,
  isOwnerMonthlyReportDue,
  monthlyOwnerReportPeriodStart,
} from "../src/index.js";

test("monthly owner report opens on the last calendar day at 9 AM India time", () => {
  assert.equal(currentMonthStartInIndia(new Date("2027-01-31T03:29:59Z")), "2027-01-01");
  assert.equal(monthlyOwnerReportPeriodStart(new Date("2027-01-31T03:29:59Z")), null);
  assert.equal(monthlyOwnerReportPeriodStart(new Date("2027-01-31T03:30:00Z")), "2027-01-01");
  assert.equal(monthlyOwnerReportPeriodStart(new Date("2027-02-28T03:30:00Z")), "2027-02-01");
  assert.equal(monthlyOwnerReportPeriodStart(new Date("2028-02-29T03:30:00Z")), "2028-02-01");
});

test("monthly reports do not run mid-month and catch up a persisted overdue period after host wake", () => {
  assert.equal(isOwnerMonthlyReportDue("2027-02-01", new Date("2027-02-15T04:00:00Z")), false);
  assert.equal(isOwnerMonthlyReportDue("2027-01-01", new Date("2027-02-15T04:00:00Z")), true);
  assert.equal(isOwnerMonthlyReportDue("2027-02-01", new Date("2027-02-28T03:29:59Z")), false);
  assert.equal(isOwnerMonthlyReportDue("2027-02-01", new Date("2027-02-28T03:30:00Z")), true);
  assert.equal(isOwnerMonthlyReportDue("2027-03-01", new Date("2027-02-28T03:30:00Z")), false);
  assert.equal(isOwnerMonthlyReportDue("invalid", new Date("2027-02-28T03:30:00Z")), false);
});
