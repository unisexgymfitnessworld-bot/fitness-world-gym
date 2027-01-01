import { z } from "zod";

function isRealIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

const isoDate = z.string().refine(isRealIsoDate);
const optionalText = z.string().trim().optional();

export const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(6),
});

const memberFieldsSchema = z.object({
  name: z.string().trim().min(1),
  phone: z.string().regex(/^\d{10}$/),
  email: z.union([z.literal(""), z.string().trim().email()]).optional().default(""),
  age: z.coerce.number().int().min(12).max(90),
  gender: z.enum(["Male", "Female", "Other"]),
  joinDate: isoDate,
  weightKg: z.coerce.number().min(20).max(250),
  heightCm: z.coerce.number().min(90).max(240),
  goal: z.enum(["Weight Loss", "Weight Gain", "Muscle Gain", "General Fitness", "Other"]),
  goalOther: optionalText,
  healthProblem: optionalText,
  specialInstruction: optionalText,
  warmupExercises: optionalText,
  flexibilityTraining: optionalText,
  cardioTraining: optionalText,
  planType: z.enum(["1 Month", "2 Months", "3 Months", "6 Months", "1 Year", "Custom"]),
  membershipStart: isoDate,
  membershipDue: isoDate,
  feesAmount: z.coerce.number().min(0),
  paymentStatus: z.enum(["Paid", "Pending", "Partially Paid"]),
  initialPaymentMethod: z.enum(["Cash", "UPI", "Card", "Bank Transfer", "Other"]).default("Cash"),
  avatar: z.string().optional(),
  trainingType: z.enum(["Personal", "General", "Couple"]),
  address: z.string().trim().default(""),
  partialPaidAmount: z.coerce.number().min(0).default(0),
  balanceAmount: z.coerce.number().min(0).default(0),
  smsReminderOptIn: z.boolean().default(false),
  whatsappReminderOptIn: z.boolean().default(false),
  whatsappReceiptOptIn: z.boolean().default(false),
  smsReceiptOptIn: z.boolean().default(false),
  emailReceiptOptIn: z.boolean().default(false),
});

type MemberRuleInput = Pick<z.infer<typeof memberFieldsSchema>,
  "goal" | "goalOther" | "email" | "emailReceiptOptIn" | "smsReceiptOptIn" | "membershipDue" | "membershipStart" | "paymentStatus" | "partialPaidAmount" | "feesAmount">;

function validateMemberRules(value: MemberRuleInput, ctx: z.RefinementCtx): void {
  if (value.smsReceiptOptIn) {
    ctx.addIssue({ code: "custom", path: ["smsReceiptOptIn"], message: "Payment receipts are sent by WhatsApp PDF only" });
  }
  if (value.emailReceiptOptIn) {
    ctx.addIssue({ code: "custom", path: ["emailReceiptOptIn"], message: "Payment receipts are sent by WhatsApp PDF only" });
  }
  if (value.goal === "Other" && !value.goalOther?.trim()) {
    ctx.addIssue({
      code: "custom",
      path: ["goalOther"],
      message: "Describe the member’s goal",
    });
  }

  if (value.membershipDue < value.membershipStart) {
    ctx.addIssue({
      code: "custom",
      path: ["membershipDue"],
      message: "Due date must be on or after the start date",
    });
  }

  if (value.paymentStatus === "Partially Paid") {
    if (value.partialPaidAmount < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["partialPaidAmount"],
        message: "Partial amount must be at least 1",
      });
    } else if (value.partialPaidAmount >= value.feesAmount) {
      ctx.addIssue({
        code: "custom",
        path: ["partialPaidAmount"],
        message: "Partial amount must be less than fees (use Paid if it is fully settled)",
      });
    }
  }
}

export const memberInputSchema = memberFieldsSchema.superRefine(validateMemberRules);

// Consent is optional on updates so older clients cannot silently revoke
// permission while changing unrelated member details. New member creation
// still defaults both channels to opted out.
export const memberUpdateSchema = memberFieldsSchema.omit({
  joinDate: true, planType: true, membershipStart: true, membershipDue: true, feesAmount: true,
  paymentStatus: true, initialPaymentMethod: true, partialPaidAmount: true, balanceAmount: true,
}).extend({
  smsReminderOptIn: z.boolean().optional(),
  whatsappReminderOptIn: z.boolean().optional(),
  whatsappReceiptOptIn: z.boolean().optional(),
  smsReceiptOptIn: z.boolean().optional(),
  emailReceiptOptIn: z.boolean().optional(),
}).superRefine((value, ctx) => {
  if (value.goal === "Other" && !value.goalOther) {
    ctx.addIssue({ code: "custom", path: ["goalOther"], message: "Describe the member’s goal" });
  }
  if (value.emailReceiptOptIn) {
    ctx.addIssue({ code: "custom", path: ["emailReceiptOptIn"], message: "Payment receipts are sent by WhatsApp PDF only" });
  }
  if (value.smsReceiptOptIn) {
    ctx.addIssue({ code: "custom", path: ["smsReceiptOptIn"], message: "Payment receipts are sent by WhatsApp PDF only" });
  }
});

export const memberBatchInputSchema = z.array(memberInputSchema)
  .length(2, "Add both people in a couple together")
  .refine((members) => members.every((member) => member.trainingType === "Couple"), {
    message: "Bulk member creation is for couple memberships",
  });

export const renewSchema = z.object({
  membershipStart: isoDate,
  membershipDue: isoDate,
  feesAmount: z.coerce.number().min(0),
  planType: z.enum(["1 Month", "2 Months", "3 Months", "6 Months", "1 Year", "Custom"]).optional(),
  paymentStatus: z.enum(["Paid", "Pending", "Partially Paid"]).default("Pending"),
  partialPaidAmount: z.coerce.number().min(0).default(0),
  paymentMethod: z.enum(["Cash", "UPI", "Card", "Bank Transfer", "Other"]).default("Cash"),
  idempotencyKey: z.string().uuid().optional(),
}).superRefine((value, ctx) => {
  if (value.membershipDue < value.membershipStart) {
    ctx.addIssue({
      code: "custom",
      path: ["membershipDue"],
      message: "Due date must be on or after the start date",
    });
  }

  if (value.paymentStatus === "Partially Paid") {
    if (value.partialPaidAmount < 1) {
      ctx.addIssue({
        code: "custom",
        path: ["partialPaidAmount"],
        message: "Partial amount must be at least 1",
      });
    } else if (value.partialPaidAmount >= value.feesAmount) {
      ctx.addIssue({
        code: "custom",
        path: ["partialPaidAmount"],
        message: "Partial amount must be less than total fees (use 'Paid' if fully paid)",
      });
    }
  }

  if (value.paymentStatus === "Paid" && value.feesAmount > 0) {
    // Treat as fully paid — partialPaidAmount will equal feesAmount
  }
});

export const paymentSchema = z.object({
  paymentStatus: z.enum(["Paid", "Pending", "Partially Paid"]),
  partialPaidAmount: z.coerce.number().min(0).optional(),
  balanceAmount: z.coerce.number().min(0).optional(),
});

export const paymentReceiptSchema = z.object({
  paidOn: isoDate,
  amount: z.coerce.number().min(1).max(1_000_000),
  method: z.enum(["Cash", "UPI", "Card", "Bank Transfer", "Other"]),
  note: z.string().trim().max(180).optional().default(""),
  receiptNo: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .regex(/^[A-Za-z0-9/_-]+$/)
    .optional(),
  idempotencyKey: z.string().uuid(),
});

export const attendanceInputSchema = z.object({
  memberId: z.string().uuid(),
  visitDate: isoDate,
  weightKg: z.coerce.number().min(20).max(250).optional(),
});

export const gymClosureSchema = z.object({
  closureDate: isoDate,
  name: z.string().trim().min(1).max(80),
});

export const smsInputSchema = z.object({
  member_id: z.string().uuid(),
  message: z.string().trim().min(12).max(320),
  type: z.enum(["sms", "whatsapp"]).default("sms"),
});
