import { HttpError } from "../lib/httpError.js";
import { todayGymDate } from "../lib/gymDate.js";
import { fetchAllPages } from "../lib/paginate.js";
import { getSupabaseAdmin } from "../lib/supabase.js";
import type { DbMember, DbPaymentReceipt, Member, PaymentReceipt, PaymentReceiptInput } from "../types/index.js";
import { getMember } from "./memberService.js";
import { mapMember, mapPaymentReceipt } from "./mappers.js";

interface PaymentReceiptResult {
  receipt: PaymentReceipt;
  member: Member;
}

function generateReceiptNo(date = new Date()): string {
  const stamp = date.toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `FW-R-${stamp}-${suffix}`;
}

export async function listPaymentReceipts(memberId: string, ownerUserId: string): Promise<PaymentReceipt[]> {
  await getMember(memberId, ownerUserId);
  const rows = await fetchAllPages<DbPaymentReceipt>((from, to) => getSupabaseAdmin()
    .from("payment_receipts")
    .select("*,payment_receipt_deliveries(status,last_error_code),payment_receipt_channel_deliveries(channel,status,last_error_code)")
    .eq("member_id", memberId)
    .eq("owner_user_id", ownerUserId)
    .order("paid_on", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, to), "PAYMENT_RECEIPTS_LIST_FAILED");
  return rows.map(mapPaymentReceipt);
}

export async function listAllPaymentReceipts(ownerUserId: string): Promise<PaymentReceipt[]> {
  const rows = await fetchAllPages<DbPaymentReceipt>((from, to) => getSupabaseAdmin()
    .from("payment_receipts")
    .select("*")
    .eq("owner_user_id", ownerUserId)
    .order("paid_on", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, to), "PAYMENT_RECEIPTS_LIST_FAILED");
  return rows.map(mapPaymentReceipt);
}

export async function createPaymentReceipt(memberId: string, input: PaymentReceiptInput, ownerUserId: string): Promise<PaymentReceiptResult> {
  const member = await getMember(memberId, ownerUserId);
  const receiptNo = input.receiptNo?.trim() || generateReceiptNo();
  const { data, error } = await getSupabaseAdmin().rpc("collect_member_payment_atomic", {
    p_member_id: memberId,
    p_owner_user_id: ownerUserId,
    p_paid_on: input.paidOn,
    p_amount: input.amount,
    p_method: input.method,
    p_note: input.note ?? "",
    p_receipt_no: receiptNo,
    p_today: todayGymDate(),
    p_idempotency_key: input.idempotencyKey,
  });

  if (error || !data) {
    const message = error?.message ?? "Unable to record payment";
    if (message.includes("MEMBER_NOT_FOUND")) throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found");
    if (message.includes("MEMBER_DELETED")) throw new HttpError(409, "MEMBER_DELETED", "Deleted members cannot receive payments");
    if (message.includes("PAYMENT_REQUEST_KEY_REUSED")) throw new HttpError(409, "PAYMENT_REQUEST_KEY_REUSED", "This request key was already used for a different payment. Start a new payment attempt.");
    if (message.includes("PAYMENT_DATE_IN_FUTURE")) throw new HttpError(400, "PAYMENT_DATE_IN_FUTURE", "Payment date can’t be in the future");
    if (message.includes("PAYMENT_NOT_REQUIRED")) throw new HttpError(400, "PAYMENT_NOT_REQUIRED", "This member has no fees to collect");
    if (message.includes("PAYMENT_ALREADY_SETTLED")) throw new HttpError(409, "PAYMENT_ALREADY_SETTLED", "This member has no pending balance");
    if (message.includes("PAYMENT_EXCEEDS_BALANCE")) {
      const balance = message.match(/₹([\d.]+)/)?.[1];
      throw new HttpError(400, "PAYMENT_EXCEEDS_BALANCE", balance ? `Payment cannot exceed the pending balance of ₹${balance}` : "Payment exceeds the pending balance");
    }
    throw new HttpError(500, "PAYMENT_RECEIPT_CREATE_FAILED", message);
  }

  const result = data as { receipt: DbPaymentReceipt; member: DbMember };
  return {
    receipt: mapPaymentReceipt(result.receipt),
    member: mapMember(result.member),
  };
}
