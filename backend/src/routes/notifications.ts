import { Router } from "express";
import { HttpError } from "../lib/httpError.js";
import { requireOwnerUserId } from "../lib/requestUser.js";
import { listReminderDeliveryIssues, reviewReminderDeliveryIssue } from "../services/notificationService.js";

export const notificationsRouter = Router();

notificationsRouter.get("/reminder-issues", async (req, res, next) => {
  try {
    const issues = await listReminderDeliveryIssues(requireOwnerUserId(req));
    res.json({ success: true, data: issues });
  } catch (error) {
    next(error);
  }
});

notificationsRouter.post("/reminder-issues/:id/review", async (req, res, next) => {
  try {
    const deliveryId = req.params.id;
    if (typeof deliveryId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deliveryId)) {
      throw new HttpError(400, "INVALID_DELIVERY_ID", "Reminder delivery ID is invalid");
    }
    await reviewReminderDeliveryIssue(requireOwnerUserId(req), deliveryId);
    res.json({ success: true, data: { reviewed: true } });
  } catch (error) {
    next(error);
  }
});
