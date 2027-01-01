import { Router } from "express";
import { requireOwnerUserId } from "../lib/requestUser.js";
import { getDashboardStats, getPaymentReceiptSummary, type PaymentReceiptSummaryWindows } from "../services/dashboardService.js";

export const dashboardRouter = Router();

function optionalDate(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

dashboardRouter.get("/payment-summary", async (req, res, next) => {
  try {
    const windows: PaymentReceiptSummaryWindows = {
      rangeStart: optionalDate(req.query.rangeStart),
      rangeEnd: optionalDate(req.query.rangeEnd),
      currentMonthStart: typeof req.query.currentMonthStart === "string" ? req.query.currentMonthStart : "",
      currentMonthEnd: typeof req.query.currentMonthEnd === "string" ? req.query.currentMonthEnd : "",
      selectedMonthStart: optionalDate(req.query.selectedMonthStart),
      selectedMonthEnd: optionalDate(req.query.selectedMonthEnd),
    };
    res.json({ success: true, data: await getPaymentReceiptSummary(requireOwnerUserId(req), windows) });
  } catch (error) {
    next(error);
  }
});

dashboardRouter.get("/stats", async (req, res, next) => {
  try {
    res.json({ success: true, data: await getDashboardStats(requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});
