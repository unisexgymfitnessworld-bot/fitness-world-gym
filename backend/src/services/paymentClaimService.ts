import { randomUUID } from "node:crypto";
import { HttpError } from "../lib/httpError.js";
import { getSupabaseAdmin } from "../lib/supabase.js";

export interface PaymentClaimReviewInput {
  action: "approve" | "reject";
  memberId?: string;
  amount?: number;
  method?: "Cash" | "UPI" | "Card" | "Bank Transfer" | "Other";
  paidOn?: string;
  note?: string;
}

export async function listPaymentClaims(workspaceOwnerUserId: string): Promise<unknown[]> {
  const { data, error } = await getSupabaseAdmin().rpc("list_whatsapp_payment_claims", {
    p_workspace_owner_user_id: workspaceOwnerUserId,
  });
  if (error) throw new HttpError(500, "PAYMENT_CLAIMS_LOAD_FAILED", "Could not load WhatsApp payment claims");
  return Array.isArray(data) ? data : [];
}

export async function reviewPaymentClaim(
  workspaceOwnerUserId: string,
  reviewerUserId: string,
  claimId: string,
  input: PaymentClaimReviewInput,
): Promise<unknown> {
  const receiptNo = input.action === "approve"
    ? `FW-WA-${Date.now().toString(36).toUpperCase()}-${randomUUID().slice(0, 4).toUpperCase()}`
    : null;
  const { data, error } = await getSupabaseAdmin().rpc("review_whatsapp_payment_claim", {
    p_workspace_owner_user_id: workspaceOwnerUserId,
    p_claim_id: claimId,
    p_reviewer_user_id: reviewerUserId,
    p_action: input.action,
    p_member_id: input.memberId ?? null,
    p_amount: input.amount ?? null,
    p_method: input.method ?? null,
    p_paid_on: input.paidOn ?? null,
    p_receipt_no: receiptNo,
    p_note: input.note ?? null,
    p_today: input.action === "approve" ? new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()) : null,
  });
  if (error) {
    if (error.message.includes("PAYMENT_CLAIM_NOT_FOUND")) throw new HttpError(404, "PAYMENT_CLAIM_NOT_FOUND", "Payment claim not found");
    if (error.message.includes("PAYMENT_CLAIM_ALREADY_REVIEWED")) throw new HttpError(409, "PAYMENT_CLAIM_ALREADY_REVIEWED", "This payment claim has already been reviewed");
    throw new HttpError(400, "PAYMENT_CLAIM_REVIEW_FAILED", "Could not verify and record this payment claim");
  }
  return data;
}
