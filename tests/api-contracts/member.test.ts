import assert from "node:assert/strict";
import { test } from "node:test";
import { memberInputSchema as frontendMemberSchema } from "../../frontend/src/lib/validations.ts";
import { memberProfileToDb as expressProfileToDb } from "../../backend/src/services/mappers.ts";
import { memberInputSchema as expressMemberSchema, memberUpdateSchema as expressMemberUpdateSchema, paymentReceiptSchema as expressReceiptSchema } from "../../backend/src/services/schemas.ts";
import { memberProfileToDb as workerProfileToDb, validateMemberInput as workerMemberInput, validateMemberUpdateInput as workerMemberUpdateInput, validatePaymentReceiptInput as workerReceiptInput } from "../../workers/gymos-api/src/index.js";

const validMember = {
  name: "Contract Member",
  phone: "9876543210",
  email: "member@example.test",
  age: 30,
  gender: "Other",
  joinDate: "2026-12-01",
  weightKg: 80,
  heightCm: 180,
  goal: "General Fitness",
  planType: "2 Months",
  membershipStart: "2026-12-01",
  membershipDue: "2027-02-01",
  feesAmount: 2400,
  paymentStatus: "Partially Paid",
  initialPaymentMethod: "UPI",
  trainingType: "General",
  address: "",
  partialPaidAmount: 900,
  balanceAmount: 1500,
  smsReminderOptIn: true,
  whatsappReminderOptIn: false,
  whatsappReceiptOptIn: false,
  smsReceiptOptIn: false,
  emailReceiptOptIn: false,
};

test("frontend, Express, and Worker accept the same member lifecycle payload and reminder permissions", () => {
  const frontend = frontendMemberSchema.parse(validMember);
  const express = expressMemberSchema.parse(validMember);
  const worker = workerMemberInput(validMember);

  for (const parsed of [frontend, express, worker]) {
    assert.equal(parsed.planType, "2 Months");
    assert.equal(parsed.membershipDue, "2027-02-01");
    assert.equal(parsed.partialPaidAmount, 900);
    assert.equal(parsed.balanceAmount, 1500);
    assert.equal(parsed.smsReminderOptIn, true);
    assert.equal(parsed.whatsappReminderOptIn, false);
    assert.equal(parsed.whatsappReceiptOptIn, false);
    assert.equal(parsed.email?.toLowerCase(), "member@example.test");
    assert.equal(parsed.smsReceiptOptIn, false);
    assert.equal(parsed.emailReceiptOptIn, false);
  }
});

test("profile updates cannot overwrite newer payments, dates, or membership status", () => {
  const staleEdit = { ...validMember, name: "Updated Member", status: "Active", whatsappReceiptOptIn: true };
  const express = expressProfileToDb(expressMemberUpdateSchema.parse(staleEdit));
  const worker = workerProfileToDb(workerMemberUpdateInput(staleEdit));
  assert.deepEqual(express, worker);
  assert.equal(worker.name, "Updated Member");
  assert.equal(worker.whatsapp_receipt_opt_in, true);
  assert.equal(worker.email_receipt_opt_in, false);
  assert.equal(worker.email, "member@example.test");
  for (const field of ["fees_amount", "payment_status", "partial_paid_amount", "balance_amount", "membership_start", "membership_due", "status"]) {
    assert.equal(Object.hasOwn(worker, field), false, field);
  }
});

test("all runtimes default omitted message and receipt permissions to opted out and reject invalid consent values", () => {
  const { smsReminderOptIn: _sms, whatsappReminderOptIn: _whatsapp, whatsappReceiptOptIn: _waReceipt,
    smsReceiptOptIn: _smsReceipt, emailReceiptOptIn: _emailReceipt, ...withoutConsent } = validMember;
  const frontend = frontendMemberSchema.parse(withoutConsent);
  const express = expressMemberSchema.parse(withoutConsent);
  const worker = workerMemberInput(withoutConsent);

  for (const parsed of [frontend, express, worker]) {
    assert.equal(parsed.smsReminderOptIn, false);
    assert.equal(parsed.whatsappReminderOptIn, false);
    assert.equal(parsed.whatsappReceiptOptIn, false);
    assert.equal(parsed.smsReceiptOptIn, false);
    assert.equal(parsed.emailReceiptOptIn, false);
  }

  const invalidConsent = { ...validMember, smsReminderOptIn: "yes" };
  assert.equal(frontendMemberSchema.safeParse(invalidConsent).success, false);
  assert.equal(expressMemberSchema.safeParse(invalidConsent).success, false);
  assert.throws(() => workerMemberInput(invalidConsent), /SMS reminder consent must be true or false/);
  const invalidNullConsent = { ...validMember, smsReminderOptIn: null };
  assert.equal(frontendMemberSchema.safeParse(invalidNullConsent).success, false);
  assert.equal(expressMemberSchema.safeParse(invalidNullConsent).success, false);
  assert.throws(() => workerMemberInput(invalidNullConsent), /SMS reminder consent must be true or false/);

  const expressUpdate = expressMemberUpdateSchema.parse(withoutConsent);
  const workerUpdate = workerMemberUpdateInput(withoutConsent);
  assert.equal(expressUpdate.smsReminderOptIn, undefined);
  assert.equal(expressUpdate.whatsappReminderOptIn, undefined);
  assert.equal(workerUpdate.smsReminderOptIn, undefined);
  assert.equal(workerUpdate.whatsappReminderOptIn, undefined);
});

test("member payment receipts are WhatsApp PDF only in every API runtime", () => {
  const invalid = { ...validMember, emailReceiptOptIn: true };
  assert.equal(frontendMemberSchema.safeParse(invalid).success, false);
  assert.equal(expressMemberSchema.safeParse(invalid).success, false);
  assert.throws(() => workerMemberInput(invalid), /Payment receipts are sent by WhatsApp PDF only/);

  const sms = { ...validMember, smsReceiptOptIn: true };
  assert.equal(frontendMemberSchema.safeParse(sms).success, false);
  assert.equal(expressMemberSchema.safeParse(sms).success, false);
  assert.throws(() => workerMemberInput(sms), /Payment receipts are sent by WhatsApp PDF only/);
});

test("Express and Worker agree on receipt validation and idempotency requirements", () => {
  const receipt = {
    paidOn: "2026-12-18",
    amount: 1500,
    method: "UPI",
    note: "Balance settlement",
    idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  };
  const express = expressReceiptSchema.parse(receipt);
  const worker = workerReceiptInput(receipt);
  assert.equal(express.amount, worker.amount);
  assert.equal(express.idempotencyKey, worker.idempotencyKey);
  assert.equal(express.method, worker.method);

  const missingKey = { ...receipt, idempotencyKey: undefined };
  assert.equal(expressReceiptSchema.safeParse(missingKey).success, false);
  assert.throws(() => workerReceiptInput(missingKey), /payment request key is invalid/);
});
