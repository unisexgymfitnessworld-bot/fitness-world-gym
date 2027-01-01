import { memberInputSchema } from "./validations";
import { genderOptions, goalOptions, paymentMethodOptions, planOptions, trainingTypeOptions, type Member, type MemberInput, type PaymentMethod } from "../types";

export interface ImportedMemberRow {
  input: MemberInput;
  sourceRow: number;
  paidOn?: string;
  paidAmount: number;
  paymentMethod: PaymentMethod;
  requestId: string;
  paymentRequestId: string;
}

export interface MemberSheetResult {
  rows: ImportedMemberRow[];
  skippedDuplicates: number;
  rowsNeedingPaymentDate: number;
  issues: Array<{ row: number; message: string }>;
}

const aliases: Record<string, string[]> = {
  name: ["name", "fullname", "membername", "member"],
  phone: ["phone", "mobile", "mobilenumber", "contact", "contactnumber", "whatsappnumber"],
  email: ["email", "emailaddress"],
  age: ["age"],
  gender: ["gender"],
  joinDate: ["joindate", "joineddate", "registrationdate"],
  weightKg: ["weightkg", "weight"],
  heightCm: ["heightcm", "height"],
  goal: ["goal", "fitnessgoal"],
  goalOther: ["goalother", "othergoal"],
  healthProblem: ["healthproblem", "healthnotes", "medicalnotes"],
  specialInstruction: ["specialinstruction", "instructions"],
  planType: ["plantype", "plan", "membershipplan"],
  membershipStart: ["startdate", "membershipstart", "planstartdate"],
  membershipDue: ["planduedate", "renewaldate", "membershipdue", "duedate", "expirydate", "planrenewaldate"],
  feesAmount: ["fees", "feesamount", "planfees", "membershipfees", "amount"],
  paymentStatus: ["paymentstatus", "payment"],
  paidAmount: ["partialpaidamount", "amountpaid", "paidamount", "currentpaidamount"],
  balanceAmount: ["balanceamount", "balance", "amountdue", "pendingamount", "currentopenbalance", "outstandingbalance"],
  paidOn: ["paymentdate", "paidon", "lastpaymentdate", "lastpaidon"],
  initialPaymentMethod: ["paymentmethod", "initialpaymentmethod", "method"],
  trainingType: ["trainingtype", "membershiptype"],
  address: ["address", "location"],
};

const templateHeaders = [
  "Name", "Phone", "Email", "Age", "Gender", "Join Date", "Weight (kg)", "Height (cm)", "Goal", "Other Goal",
  "Plan Type", "Start Date", "Plan Renewal Date", "Fees", "Payment Status", "Amount Paid", "Balance Amount", "Payment Date", "Payment Method", "Training Type", "Address",
];

function normalizeHeader(value: unknown): string {
  return String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
}

function readCell(row: unknown[], headers: Map<string, number>, field: string): unknown {
  const aliasesForField = aliases[field] ?? [field];
  const index = aliasesForField.map(alias => headers.get(alias)).find(value => value !== undefined);
  return index === undefined ? "" : row[index] ?? "";
}

function cellText(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? "").trim();
}

function numberValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const cleaned = String(value ?? "").trim().replace(/[₹,\s]/g, "");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateValue(value: unknown): string {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "number" && value >= 1) {
    const day = Math.floor(value);
    return new Date(Date.UTC(1899, 11, 30 + day)).toISOString().slice(0, 10);
  }
  const text = String(value ?? "").trim();
  const iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso?.[1] && iso[2] && iso[3]) return iso[1] + "-" + iso[2].padStart(2, "0") + "-" + iso[3].padStart(2, "0");
  const dmy = text.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy?.[1] && dmy[2] && dmy[3]) {
    const year = dmy[3].length === 2 ? "20" + dmy[3] : dmy[3];
    return year + "-" + dmy[2].padStart(2, "0") + "-" + dmy[1].padStart(2, "0");
  }
  return text;
}

function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00.000Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function enumValue<T extends readonly string[]>(value: unknown, allowed: T, aliasesFor: Record<string, string> = {}): T[number] | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const match = allowed.find(option => option.toLowerCase() === text.toLowerCase());
  if (match) return match;
  const alias = aliasesFor[normalizeHeader(text)];
  return allowed.find(option => option === alias) ?? null;
}

function phoneValue(value: unknown): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length > 10 && digits.startsWith("91") ? digits.slice(-10) : digits;
}

export function parseMemberSheetRows(inputRows: unknown[][], members: Member[], today = new Date().toISOString().slice(0, 10)): MemberSheetResult {
  const [rawHeaders, ...dataRows] = inputRows;
  if (!rawHeaders?.length) throw new Error("The first sheet is empty. Add a header row and member rows.");
  const headerMap = new Map<string, number>();
  rawHeaders.forEach((header, index) => {
    const normalized = normalizeHeader(header);
    if (normalized && !headerMap.has(normalized)) headerMap.set(normalized, index);
  });
  const requiredFields = ["name", "phone", "age", "gender", "weightKg", "heightCm", "goal", "planType", "membershipStart", "membershipDue", "feesAmount"];
  const missing = requiredFields.filter(field => !(aliases[field] ?? [field]).some(alias => headerMap.has(alias)));
  if (missing.length) {
    const labels: Record<string, string> = {
      name: "Name", phone: "Phone", age: "Age", gender: "Gender", weightKg: "Weight (kg)", heightCm: "Height (cm)",
      goal: "Goal", planType: "Plan Type", membershipStart: "Membership Start", membershipDue: "Plan Renewal Date", feesAmount: "Fees Amount",
    };
    throw new Error(`Add these required columns to the first row: ${missing.map(field => labels[field] ?? field).join(", ")}. Join Date may be blank; Membership Start will be used.`);
  }
  if (dataRows.length > 500) throw new Error("This import supports up to 500 member rows at a time.");

  const existing = new Set(members.filter(member => member.status !== "Deleted").map(member => `${phoneValue(member.phone)}:${member.name.trim().toLowerCase()}`));
  const seen = new Set<string>();
  const result: MemberSheetResult = { rows: [], skippedDuplicates: 0, rowsNeedingPaymentDate: 0, issues: [] };
  for (const [index, row] of dataRows.entries()) {
    if (!row.some(value => String(value ?? "").trim())) continue;
    const sourceRow = index + 2;
    const name = cellText(readCell(row, headerMap, "name"));
    const phone = phoneValue(readCell(row, headerMap, "phone"));
    const profileKey = `${phone}:${name.toLowerCase()}`;
    if (existing.has(profileKey) || seen.has(profileKey)) { result.skippedDuplicates += 1; continue; }

    const membershipStart = dateValue(readCell(row, headerMap, "membershipStart"));
    const joinRaw = readCell(row, headerMap, "joinDate");
    const joinDate = joinRaw === "" ? membershipStart : dateValue(joinRaw);
    const paymentRaw = normalizeHeader(readCell(row, headerMap, "paymentStatus"));
    const paymentStatus = enumValue(readCell(row, headerMap, "paymentStatus"), ["Paid", "Pending", "Partially Paid"] as const, {
      unpaid: "Pending", due: "Pending", notpaid: "Pending", clear: "Paid", settled: "Paid", partial: "Partially Paid",
    }) ?? (paymentRaw ? null : "Pending");
    const feesAmount = numberValue(readCell(row, headerMap, "feesAmount"));
    const paidCell = numberValue(readCell(row, headerMap, "paidAmount"));
    const balanceCell = numberValue(readCell(row, headerMap, "balanceAmount"));
    const paidAmount = paymentStatus === "Paid" ? feesAmount ?? 0 : paidCell ?? (balanceCell !== null && feesAmount !== null ? Math.max(0, feesAmount - balanceCell) : 0);
    const paidOnRaw = readCell(row, headerMap, "paidOn");
    const paidOn = paidOnRaw === "" ? "" : dateValue(paidOnRaw);
    const paymentMethod = enumValue(readCell(row, headerMap, "initialPaymentMethod"), paymentMethodOptions, {
      banktransfer: "Bank Transfer", netbanking: "Bank Transfer", cash: "Cash", upi: "UPI", card: "Card", other: "Other",
    }) ?? "Cash";
    const gender = enumValue(readCell(row, headerMap, "gender"), genderOptions, { m: "Male", f: "Female" });
    const goal = enumValue(readCell(row, headerMap, "goal"), goalOptions, {
      fitness: "General Fitness", general: "General Fitness", weightloss: "Weight Loss", weightgain: "Weight Gain", bodybuilding: "Muscle Gain", musclebuilding: "Muscle Gain",
    });
    const planType = enumValue(readCell(row, headerMap, "planType"), planOptions, {
      monthly: "1 Month", quarterly: "3 Months", halfyearly: "6 Months", yearly: "1 Year", annual: "1 Year",
    });
    const trainingType = enumValue(readCell(row, headerMap, "trainingType"), trainingTypeOptions, { solo: "Personal", group: "General", couple: "Couple" }) ?? "General";
    const input = {
      name,
      phone,
      email: cellText(readCell(row, headerMap, "email")),
      age: numberValue(readCell(row, headerMap, "age")),
      gender,
      joinDate,
      weightKg: numberValue(readCell(row, headerMap, "weightKg")),
      heightCm: numberValue(readCell(row, headerMap, "heightCm")),
      goal,
      goalOther: cellText(readCell(row, headerMap, "goalOther")) || undefined,
      healthProblem: cellText(readCell(row, headerMap, "healthProblem")) || undefined,
      specialInstruction: cellText(readCell(row, headerMap, "specialInstruction")) || undefined,
      planType,
      membershipStart,
      membershipDue: dateValue(readCell(row, headerMap, "membershipDue")),
      feesAmount,
      paymentStatus: "Pending" as const,
      initialPaymentMethod: "Cash" as const,
      trainingType,
      address: cellText(readCell(row, headerMap, "address")),
      partialPaidAmount: 0,
      balanceAmount: feesAmount,
      smsReminderOptIn: false,
      whatsappReminderOptIn: false,
      whatsappReceiptOptIn: false,
      smsReceiptOptIn: false,
      emailReceiptOptIn: false,
    };
    if (feesAmount !== null && (paidAmount < 0 || paidAmount > feesAmount)) {
      result.issues.push({ row: sourceRow, message: "Amount paid cannot be below zero or greater than the member fees." });
      continue;
    }
    const parsed = memberInputSchema.safeParse(input);
    if (!parsed.success || !paymentStatus || feesAmount === null) {
      result.issues.push({ row: sourceRow, message: parsed.success ? "Check the payment status and fees value." : parsed.error.issues[0]?.message ?? "Check this row." });
      continue;
    }
    const validPaymentDate = isCalendarDate(paidOn);
    if (paidAmount > 0 && paidAmount <= feesAmount && validPaymentDate && isCalendarDate(today) && paidOn <= today) {
      result.rows.push({ input: parsed.data, sourceRow, paidOn, paidAmount, paymentMethod, requestId: crypto.randomUUID(), paymentRequestId: crypto.randomUUID() });
    } else {
      if (paidAmount > 0) result.rowsNeedingPaymentDate += 1;
      result.rows.push({ input: parsed.data, sourceRow, paidAmount: 0, paymentMethod, requestId: crypto.randomUUID(), paymentRequestId: crypto.randomUUID() });
    }
    seen.add(profileKey);
  }
  return result;
}

export async function readMemberSpreadsheet(file: File, members: Member[], today?: string): Promise<MemberSheetResult> {
  if (file.size > 10_000_000) throw new Error("Choose a spreadsheet smaller than 10 MB.");
  const xlsx = await import("xlsx");
  const workbook = xlsx.read(await file.arrayBuffer(), { type: "array", cellDates: true, sheetRows: 502 });
  const firstSheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
  if (!firstSheet) throw new Error("This spreadsheet has no readable worksheet.");
  const rows = xlsx.utils.sheet_to_json(firstSheet, { header: 1, raw: true, defval: "", blankrows: false }) as unknown[][];
  return parseMemberSheetRows(rows, members, today);
}

export async function downloadMemberImportTemplate(): Promise<void> {
  const xlsx = await import("xlsx");
  const worksheet = xlsx.utils.aoa_to_sheet([templateHeaders]);
  worksheet["!cols"] = templateHeaders.map(header => ({ wch: Math.max(15, header.length + 3) }));
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, worksheet, "Members");
  xlsx.writeFile(workbook, "Fitness-World-member-import-template.xlsx", { compression: true });
}
