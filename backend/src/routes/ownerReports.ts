import { Router } from "express";
import { z } from "zod";
import { HttpError } from "../lib/httpError.js";
import { requireOwnerUserId } from "../lib/requestUser.js";
import type { AuthenticatedRequest } from "../types/index.js";
import { validateBody } from "../middleware/validate.js";
import { getOwnerReportSettings, saveOwnerReportSettings } from "../services/ownerReportService.js";

export const ownerReportsRouter = Router();

const settingsSchema = z.object({
  monthlyReportEnabled: z.boolean(),
  emailEnabled: z.boolean(),
  whatsappEnabled: z.boolean(),
  whatsappRecipient: z.string().trim().max(40).default(""),
});

function requireTrainer(req: AuthenticatedRequest): string {
  if (req.authUser?.app_metadata?.role !== "trainer") {
    throw new HttpError(403, "TRAINER_REQUIRED", "Only a gym owner can manage owner report settings");
  }
  return requireOwnerUserId(req);
}

ownerReportsRouter.get("/settings", async (req, res, next) => {
  try {
    res.json({ success: true, data: await getOwnerReportSettings(requireTrainer(req as AuthenticatedRequest)) });
  } catch (error) {
    next(error);
  }
});

ownerReportsRouter.put("/settings", validateBody(settingsSchema), async (req, res, next) => {
  try {
    const ownerUserId = requireTrainer(req as AuthenticatedRequest);
    const actorUserId = (req as AuthenticatedRequest).authUser?.id;
    if (!actorUserId) throw new HttpError(401, "UNAUTHORIZED", "Missing trainer session");
    res.json({ success: true, data: await saveOwnerReportSettings(ownerUserId, actorUserId, req.body) });
  } catch (error) {
    next(error);
  }
});
