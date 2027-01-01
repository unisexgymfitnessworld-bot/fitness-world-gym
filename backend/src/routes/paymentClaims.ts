import { Router } from "express";
import { z } from "zod";
import { HttpError } from "../lib/httpError.js";
import { requireOwnerUserId } from "../lib/requestUser.js";
import { validateBody } from "../middleware/validate.js";
import type { AuthenticatedRequest } from "../types/index.js";
import { listPaymentClaims, reviewPaymentClaim } from "../services/paymentClaimService.js";

export const paymentClaimsRouter = Router();

const reviewSchema = z.object({
  action: z.enum(["approve", "reject"]).optional(),
  memberId: z.string().uuid().optional(),
  amount: z.number().finite().min(1).max(1_000_000).optional(),
  method: z.enum(["Cash", "UPI", "Card", "Bank Transfer", "Other"]).optional(),
  paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  note: z.string().trim().max(180).optional(),
}).superRefine((value, context) => {
  if (value.action === "approve" && (!value.memberId || value.amount === undefined || !value.method || !value.paidOn)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Choose the member and enter verified payment details before approval." });
  }
});

function trainerContext(req: AuthenticatedRequest): { ownerUserId: string; reviewerUserId: string } {
  if (req.authUser?.app_metadata?.role !== "trainer") {
    throw new HttpError(403, "TRAINER_REQUIRED", "Only a gym trainer can review payment claims");
  }
  if (!req.authUser.id) throw new HttpError(401, "UNAUTHORIZED", "Missing trainer session");
  return { ownerUserId: requireOwnerUserId(req), reviewerUserId: req.authUser.id };
}

paymentClaimsRouter.get("/", async (req, res, next) => {
  try {
    const { ownerUserId } = trainerContext(req as AuthenticatedRequest);
    res.json({ success: true, data: await listPaymentClaims(ownerUserId) });
  } catch (error) {
    next(error);
  }
});

paymentClaimsRouter.post("/:id/:action", validateBody(reviewSchema), async (req, res, next) => {
  try {
    const { ownerUserId, reviewerUserId } = trainerContext(req as AuthenticatedRequest);
    const rawId = req.params.id;
    const rawAction = req.params.action;
    const id = Array.isArray(rawId) ? rawId[0] : rawId;
    const action = Array.isArray(rawAction) ? rawAction[0] : rawAction;
    if (!id || !/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "INVALID_PAYMENT_CLAIM_ID", "Payment claim ID is invalid");
    if (action !== "approve" && action !== "reject") throw new HttpError(404, "NOT_FOUND", "Payment claim action not found");
    const input = { ...req.body, action } as z.infer<typeof reviewSchema> & { action: "approve" | "reject" };
    res.json({ success: true, data: await reviewPaymentClaim(ownerUserId, reviewerUserId, id, input) });
  } catch (error) {
    next(error);
  }
});
