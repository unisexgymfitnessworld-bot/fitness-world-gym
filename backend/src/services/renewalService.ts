import { HttpError } from "../lib/httpError.js";
import { fetchAllPages } from "../lib/paginate.js";
import { getSupabaseAdmin } from "../lib/supabase.js";
import type { DbMember, DbRenewalHistoryEntry, Member, RenewalHistoryEntry } from "../types/index.js";
import { mapRenewalHistory } from "./mappers.js";

export async function listRenewalHistory(memberId: string, ownerUserId: string): Promise<RenewalHistoryEntry[]> {
  const rows = await fetchAllPages<DbRenewalHistoryEntry>((from, to) => getSupabaseAdmin()
    .from("renewal_history")
    .select("*")
    .eq("member_id", memberId)
    .eq("owner_user_id", ownerUserId)
    .order("renewed_on", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, to), "RENEWAL_HISTORY_LIST_FAILED");
  return rows.map(mapRenewalHistory);
}

export async function listAllRenewalHistory(ownerUserId: string): Promise<RenewalHistoryEntry[]> {
  const rows = await fetchAllPages<DbRenewalHistoryEntry>((from, to) => getSupabaseAdmin()
    .from("renewal_history")
    .select("*")
    .eq("owner_user_id", ownerUserId)
    .order("renewed_on", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: true })
    .range(from, to), "RENEWAL_HISTORY_LIST_FAILED");
  return rows.map(mapRenewalHistory);
}

export function memberOwnerUserId(row: DbMember | null | undefined): string | null {
  const owner = (row as DbMember & { owner_user_id?: string | null } | null | undefined)?.owner_user_id;
  return owner ?? null;
}
