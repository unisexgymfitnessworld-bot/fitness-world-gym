import { addMonths, format, parseISO } from "date-fns";
import { HttpError } from "../lib/httpError.js";
import { todayGymDate } from "../lib/gymDate.js";
import { fetchAllPages } from "../lib/paginate.js";
import { getSupabaseAdmin } from "../lib/supabase.js";
import type { AttendanceEntry, DbAttendanceEntry } from "../types/index.js";
import { mapAttendance } from "./mappers.js";
import { getMember } from "./memberService.js";

export async function listAttendance(memberId: string, ownerUserId: string, month?: string): Promise<AttendanceEntry[]> {
  await getMember(memberId, ownerUserId);
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new HttpError(400, "INVALID_ATTENDANCE_MONTH", "Month must use YYYY-MM format");
  }
  const monthStart = month ? parseISO(`${month}-01`) : null;
  const nextMonthStart = monthStart ? format(addMonths(monthStart, 1), "yyyy-MM-dd") : null;
  const buildQuery = () => {
    let query = getSupabaseAdmin()
      .from("attendance")
      .select("*")
      .eq("member_id", memberId)
      .order("visit_date", { ascending: false })
      .order("id", { ascending: true });
    if (month && nextMonthStart) {
      query = query.gte("visit_date", `${month}-01`).lt("visit_date", nextMonthStart);
    }
    return query;
  };
  const rows = await fetchAllPages<DbAttendanceEntry>((from, to) => buildQuery().range(from, to), "ATTENDANCE_LIST_FAILED");
  return rows.map(mapAttendance);
}

export async function listAllAttendance(ownerUserId: string): Promise<AttendanceEntry[]> {
  const rows = await fetchAllPages<DbAttendanceEntry>((from, to) => getSupabaseAdmin()
    .from("attendance")
    .select("*, members!inner(owner_user_id)")
    .eq("members.owner_user_id", ownerUserId)
    .order("visit_date", { ascending: false })
    .order("id", { ascending: true })
    .range(from, to), "ATTENDANCE_LIST_FAILED");
  return rows.map(mapAttendance);
}

export async function listLatestAttendance(ownerUserId: string): Promise<AttendanceEntry[]> {
  const rows = await fetchAllPages<DbAttendanceEntry>((from, to) => getSupabaseAdmin()
    .from("member_latest_attendance")
    .select("id,member_id,visit_date,weight_kg,created_at,owner_user_id")
    .eq("owner_user_id", ownerUserId)
    .order("member_id", { ascending: true })
    .range(from, to), "ATTENDANCE_LIST_FAILED");
  return rows.map(mapAttendance);
}

export async function createAttendance(memberId: string, visitDate: string, ownerUserId: string, weightKg?: number): Promise<AttendanceEntry> {
  const { data, error } = await getSupabaseAdmin().rpc("create_attendance_atomic", {
    p_member_id: memberId,
    p_owner_user_id: ownerUserId,
    p_visit_date: visitDate,
    p_weight_kg: weightKg ?? null,
    p_today: todayGymDate(),
  });

  if (error || !data) {
    const message = error?.message ?? "Unable to create attendance";
    if (message.includes("MEMBER_NOT_FOUND")) throw new HttpError(404, "MEMBER_NOT_FOUND", "Member not found");
    if (message.includes("MEMBER_DELETED")) throw new HttpError(409, "MEMBER_DELETED", "Deleted members can’t check in");
    if (message.includes("VISIT_DATE_IN_FUTURE")) throw new HttpError(400, "VISIT_DATE_IN_FUTURE", "A visit can’t be recorded for a future date");
    if (message.includes("VISIT_OUTSIDE_MEMBERSHIP")) throw new HttpError(400, "VISIT_OUTSIDE_MEMBERSHIP", "Choose a date within the member’s membership period");
    if (message.includes("GYM_CLOSED")) throw new HttpError(409, "GYM_CLOSED", message.includes("Sundays") ? "The gym is closed on Sundays. Membership dates still follow the calendar." : "The gym is closed on this date. Membership dates still follow the calendar.");
    if (message.includes("MEMBERSHIP_INACTIVE")) throw new HttpError(409, "MEMBERSHIP_INACTIVE", "This member can’t check in today while their membership is inactive");
    if (message.includes("VISIT_ALREADY_LOGGED")) throw new HttpError(409, "VISIT_ALREADY_LOGGED", "A visit is already logged for this member on that date");
    throw new HttpError(500, "ATTENDANCE_CREATE_FAILED", message);
  }
  const attendanceRow = Array.isArray(data) ? data[0] : data;
  if (!attendanceRow) throw new HttpError(500, "ATTENDANCE_CREATE_FAILED", "Unable to create attendance");
  return mapAttendance(attendanceRow as DbAttendanceEntry);
}

export async function deleteAttendance(attendanceId: string, ownerUserId: string): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { data: attendance, error: lookupError } = await supabase
    .from("attendance")
    .select("id,member_id,members!inner(owner_user_id)")
    .eq("id", attendanceId)
    .eq("members.owner_user_id", ownerUserId)
    .maybeSingle();
  if (lookupError) throw new HttpError(500, "ATTENDANCE_LOOKUP_FAILED", lookupError.message);
  if (!attendance) throw new HttpError(404, "ATTENDANCE_NOT_FOUND", "Attendance entry not found");
  const { error } = await supabase.from("attendance").delete().eq("id", attendanceId);
  if (error) {
    throw new HttpError(500, "ATTENDANCE_DELETE_FAILED", error.message);
  }
}
