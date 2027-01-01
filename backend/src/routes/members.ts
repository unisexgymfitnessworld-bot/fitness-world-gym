import { Router } from "express";
import type { Request } from "express";
import { HttpError } from "../lib/httpError.js";
import { requireOwnerUserId } from "../lib/requestUser.js";
import { validateBody } from "../middleware/validate.js";
import { createMember, createMembers, deleteMember, getMember, listMembers, renewMember, suspendMember, updateMember, updatePayment } from "../services/memberService.js";
import { createPaymentReceipt, listPaymentReceipts, listAllPaymentReceipts } from "../services/paymentService.js";
import { listRenewalHistory, listAllRenewalHistory } from "../services/renewalService.js";
import { listMemberNotificationHistory } from "../services/notificationService.js";
import { memberBatchInputSchema, memberInputSchema, memberUpdateSchema, paymentReceiptSchema, paymentSchema, renewSchema } from "../services/schemas.js";
import type { PaymentReceiptInput, PaymentStatus, PlanType } from "../types/index.js";

export const membersRouter = Router();

function memberIdParam(req: Request): string {
  const id = req.params.id;
  if (typeof id !== "string" || id.length === 0) {
    throw new HttpError(400, "INVALID_MEMBER_ID", "Member id is required");
  }
  return id;
}

function signupRequestId(req: Request): string | undefined {
  const key = req.get("Idempotency-Key");
  if (key && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) {
    throw new HttpError(400, "INVALID_SIGNUP_REQUEST_KEY", "Signup request key is invalid.");
  }
  return key;
}

membersRouter.get("/", async (req, res, next) => {
  try {
    const search = req.query.search as string | undefined;
    const status = req.query.status as string | undefined;
    const goal = req.query.goal as string | undefined;
    const payment = req.query.payment as string | undefined;
    const openBalance = req.query.open_balance === "true";
    const dueSoon = req.query.due_soon === "true" || req.query.dueSoon === "true" ? true : undefined;
    const sort = req.query.sort as string | undefined;
    const page = req.query.page ? parseInt(String(req.query.page), 10) : undefined;
    const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : undefined;

    const data = await listMembers(requireOwnerUserId(req), {
      search,
      status,
      goal,
      payment,
      openBalance,
      dueSoon,
      sort,
      page,
      limit,
    });
    res.json({ success: true, data });
  } catch (error) {
    next(error);
  }
});

membersRouter.post("/bulk", validateBody(memberBatchInputSchema), async (req, res, next) => {
  try {
    res.status(201).json({ success: true, data: await createMembers(req.body, requireOwnerUserId(req), signupRequestId(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.get("/payments/all", async (req, res, next) => {
  try {
    res.json({ success: true, data: await listAllPaymentReceipts(requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.get("/renewals/all", async (req, res, next) => {
  try {
    res.json({ success: true, data: await listAllRenewalHistory(requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.get("/:id/payments", async (req, res, next) => {
  try {
    res.json({ success: true, data: await listPaymentReceipts(memberIdParam(req), requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.get("/:id/renewals", async (req, res, next) => {
  try {
    res.json({ success: true, data: await listRenewalHistory(memberIdParam(req), requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.get("/:id/messages", async (req, res, next) => {
  try {
    res.json({ success: true, data: await listMemberNotificationHistory(requireOwnerUserId(req), memberIdParam(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.get("/:id", async (req, res, next) => {
  try {
    res.json({ success: true, data: await getMember(memberIdParam(req), requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.post("/", validateBody(memberInputSchema), async (req, res, next) => {
  try {
    res.status(201).json({ success: true, data: await createMember(req.body, requireOwnerUserId(req), signupRequestId(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.post("/:id/payments", validateBody(paymentReceiptSchema), async (req, res, next) => {
  try {
    const body = req.body as PaymentReceiptInput;
    const ownerUserId = requireOwnerUserId(req);
    res.status(201).json({ success: true, data: await createPaymentReceipt(memberIdParam(req), body, ownerUserId) });
  } catch (error) {
    next(error);
  }
});

membersRouter.put("/:id", validateBody(memberUpdateSchema), async (req, res, next) => {
  try {
    res.json({ success: true, data: await updateMember(memberIdParam(req), requireOwnerUserId(req), req.body) });
  } catch (error) {
    next(error);
  }
});

membersRouter.patch("/:id/payment", validateBody(paymentSchema), async (req, res, next) => {
  try {
    const body = req.body as { paymentStatus: PaymentStatus };
    res.json({ success: true, data: await updatePayment(memberIdParam(req), body.paymentStatus) });
  } catch (error) {
    next(error);
  }
});

membersRouter.patch("/:id/renew", validateBody(renewSchema), async (req, res, next) => {
  try {
    const body = req.body as { membershipStart: string; membershipDue: string; feesAmount: number; planType?: PlanType; paymentStatus?: PaymentStatus; partialPaidAmount?: number; paymentMethod?: "Cash" | "UPI" | "Card" | "Bank Transfer" | "Other"; idempotencyKey?: string };
    res.json({ success: true, data: await renewMember(memberIdParam(req), requireOwnerUserId(req), body.membershipStart, body.membershipDue, body.feesAmount, body.planType, body.paymentStatus, body.partialPaidAmount, body.paymentMethod, body.idempotencyKey) });
  } catch (error) {
    next(error);
  }
});

membersRouter.patch("/:id/suspend", async (req, res, next) => {
  try {
    res.json({ success: true, data: await suspendMember(memberIdParam(req), requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});

membersRouter.delete("/:id", async (req, res, next) => {
  try {
    res.json({ success: true, data: await deleteMember(memberIdParam(req), requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});
