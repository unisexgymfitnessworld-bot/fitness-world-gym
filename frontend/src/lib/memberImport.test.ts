import assert from "node:assert/strict";
import test from "node:test";
import { parseMemberSheetRows, readMemberSpreadsheet } from "./memberImport";
import type { Member } from "../types";

const headers = ["Name", "Phone", "Email", "Age", "Gender", "Join Date", "Weight (kg)", "Height (cm)", "Goal", "Plan Type", "Start Date", "Plan Renewal Date", "Fees", "Payment Status", "Amount Paid", "Balance Amount", "Payment Date", "Payment Method", "Training Type", "Address"];
const member = {
  name: "Existing Member", phone: "9876543210", status: "Active",
} as Member;

test("spreadsheet import validates member rows, skips duplicates, and carries a dated receipt", () => {
  const rows = [
    headers,
    ["Asha", "9876500001", "", 27, "Female", "2026-01-01", 62, 165, "Weight Loss", "3 Months", "2026-01-01", "2026-04-01", 3000, "Partially Paid", 1000, 2000, "2026-01-10", "UPI", "Personal", ""],
    ["Existing Member", "9876543210", "", 25, "Other", "2026-01-01", 60, 160, "General Fitness", "1 Month", "2026-01-01", "2026-02-01", 1000, "Pending", 0, 1000, "", "Cash", "General", ""],
  ];
  const result = parseMemberSheetRows(rows, [member], "2026-01-20");
  assert.equal(result.rows.length, 1);
  assert.equal(result.skippedDuplicates, 1);
  assert.equal(result.rows[0]?.input.paymentStatus, "Pending");
  assert.equal(result.rows[0]?.input.whatsappReminderOptIn, false);
  assert.equal(result.rows[0]?.paidOn, "2026-01-10");
  assert.equal(result.rows[0]?.paidAmount, 1000);
  assert.equal(result.rows[0]?.paymentMethod, "UPI");
});

test("spreadsheet rows without a payment date remain pending instead of fabricating today's receipt", () => {
  const result = parseMemberSheetRows([headers, ["Asha", "9876500001", "", 27, "Female", 46023, 62, 165, "Weight Loss", "3 Months", 46023, 46114, 3000, "Paid", 3000, 0, "", "UPI", "Personal", ""]], [], "2026-01-20");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rowsNeedingPaymentDate, 1);
  assert.equal(result.rows[0]?.input.paymentStatus, "Pending");
  assert.equal(result.rows[0]?.paidAmount, 0);
});

test("bad row details are reported without silently inventing member data", () => {
  const result = parseMemberSheetRows([headers, ["Asha", "123", "", "", "", "", "", "", "", "", "", "", 3000, "Pending"]], [], "2026-01-20");
  assert.equal(result.rows.length, 0);
  assert.equal(result.issues.length, 1);
  assert.equal(result.issues[0]?.row, 2);
});

test("invalid and future payment dates never create historical receipts", () => {
  const result = parseMemberSheetRows([
    headers,
    ["Asha", "9876500001", "", 27, "Female", "2026-01-01", 62, 165, "Weight Loss", "3 Months", "2026-01-01", "2026-04-01", 3000, "Paid", 3000, 0, "31/02/2026", "UPI", "Personal", ""],
    ["Bala", "9876500002", "", 31, "Male", "2026-01-01", 78, 174, "General Fitness", "1 Month", "2026-01-01", "2026-02-01", 1000, "Paid", 1000, 0, "2026-01-21", "Cash", "General", ""],
  ], [], "2026-01-20");
  assert.equal(result.rows.length, 2);
  assert.equal(result.rowsNeedingPaymentDate, 2);
  assert.ok(result.rows.every(row => !row.paidOn && row.paidAmount === 0 && row.input.paymentStatus === "Pending"));
});

test("international phone prefix is normalized before duplicate checking", () => {
  const result = parseMemberSheetRows([
    headers,
    ["Existing Member", "+91 98765 43210", "", 27, "Other", "2026-01-01", 62, 165, "General Fitness", "1 Month", "2026-01-01", "2026-02-01", 1000, "Pending", 0, 1000, "", "Cash", "General", ""],
  ], [member], "2026-01-20");
  assert.equal(result.rows.length, 0);
  assert.equal(result.skippedDuplicates, 1);
});

test("the member-register export columns import without inventing join dates or receipts", () => {
  const appHeaders = [
    "Registration No", "Name", "Phone", "Age", "Gender", "Weight (kg)", "Height (cm)", "BMI", "Goal", "Goal Other",
    "Health Problem", "Special Instruction", "Plan Type", "Membership Start", "Plan Renewal Date", "Plan Date Type", "Fees Amount",
    "Receipts Collected All Time", "Current Open Balance", "Payment Status", "Status", "Training Type", "Address", "Partial Paid Amount", "Balance Amount", "Created At", "Updated At",
  ];
  const result = parseMemberSheetRows([
    appHeaders,
    ["FW-301", "Ravi Kumar", "9876500031", 32, "Male", 76, 174, 25.1, "Muscle Gain", "", "", "", "3 Months", "2026-11-01", "2027-02-01", "Renewal", 3000, 1000, 2000, "Partially Paid", "Active", "General", "", 1000, 2000, "2026-11-01T00:00:00.000Z", "2026-11-01T00:00:00.000Z"],
  ], [], "2026-12-31");

  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.input.joinDate, "2026-11-01");
  assert.equal(result.rows[0]?.input.membershipDue, "2027-02-01");
  assert.equal(result.rows[0]?.input.paymentStatus, "Pending");
  assert.equal(result.rowsNeedingPaymentDate, 1);
});

test("a real Excel workbook follows the same validated import path", async () => {
  const xlsx = await import("xlsx");
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([
    headers,
    ["Chitra", "9876500003", "", 29, "Female", "2026-01-01", 58, 162, "General Fitness", "1 Month", "2026-01-01", "2026-02-01", 1200, "Pending", 0, 1200, "", "Cash", "General", ""],
  ]), "Members");
  const bytes = xlsx.write(workbook, { bookType: "xlsx", type: "array" });
  const file = new File([new Uint8Array(bytes as ArrayBuffer)], "members.xlsx");
  const result = await readMemberSpreadsheet(file, [], "2026-01-20");
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0]?.input.name, "Chitra");
  assert.equal(result.rows[0]?.input.balanceAmount, 1200);
});
