import { HttpError } from "../lib/httpError.js";
import { getSupabaseAdmin } from "../lib/supabase.js";

interface NotificationDeliveryIssueRow {
  delivery_id: string;
  member_id: string;
  reminder_type: "renewal_3day" | "renewal_due" | "balance_overdue";
  channel: "sms" | "whatsapp";
  scheduled_for: string;
  status: "failed" | "unknown";
  attempt_count: number;
  next_attempt_at: string;
  last_error_code: string | null;
  updated_at: string;
}

export interface NotificationDeliveryIssue {
  id: string;
  memberId: string;
  reminderType: NotificationDeliveryIssueRow["reminder_type"];
  channel: NotificationDeliveryIssueRow["channel"];
  scheduledFor: string;
  status: NotificationDeliveryIssueRow["status"];
  attemptCount: number;
  nextAttemptAt: string;
  lastErrorCode?: string;
  updatedAt: string;
}

export async function listReminderDeliveryIssues(ownerUserId: string): Promise<NotificationDeliveryIssue[]> {
  const { data, error } = await getSupabaseAdmin().rpc("list_notification_delivery_issues", {
    p_owner_user_id: ownerUserId,
  });
  if (error) throw new HttpError(500, "REMINDER_ISSUES_LIST_FAILED", "Could not load reminder delivery updates");

  return ((data ?? []) as NotificationDeliveryIssueRow[]).map((row) => ({
    id: row.delivery_id,
    memberId: row.member_id,
    reminderType: row.reminder_type,
    channel: row.channel,
    scheduledFor: row.scheduled_for,
    status: row.status,
    attemptCount: row.attempt_count,
    nextAttemptAt: row.next_attempt_at,
    lastErrorCode: row.last_error_code ?? undefined,
    updatedAt: row.updated_at,
  }));
}

export async function reviewReminderDeliveryIssue(ownerUserId: string, deliveryId: string): Promise<void> {
  const { data, error } = await getSupabaseAdmin().rpc("review_notification_delivery_issue", {
    p_owner_user_id: ownerUserId,
    p_delivery_id: deliveryId,
  });
  if (error) throw new HttpError(500, "REMINDER_ISSUE_REVIEW_FAILED", "Could not mark the delivery update as reviewed");
  if (data !== true) throw new HttpError(404, "DELIVERY_ISSUE_NOT_FOUND", "Reminder delivery update was not found");
}

export async function listMemberNotificationHistory(ownerUserId: string, memberId: string): Promise<unknown[]> {
  const admin = getSupabaseAdmin();
  const { data: member, error: memberError } = await admin
    .from("members")
    .select("id")
    .eq("id", memberId)
    .eq("owner_user_id", ownerUserId)
    .maybeSingle();
  if (memberError) throw new HttpError(500, "MEMBER_MESSAGE_HISTORY_LOOKUP_FAILED", "Could not load this member's message history");
  if (!member) throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found");

  const { data, error } = await admin.rpc("member_notification_history", {
    p_workspace_owner_user_id: ownerUserId,
    p_member_id: memberId,
  });
  if (error) throw new HttpError(500, "MEMBER_MESSAGE_HISTORY_LOAD_FAILED", "Could not load this member's message history");
  return Array.isArray(data) ? data as unknown[] : [];
}
