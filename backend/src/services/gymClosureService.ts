import { HttpError } from "../lib/httpError.js";
import { getSupabaseAdmin } from "../lib/supabase.js";
import type { GymClosure } from "../types/index.js";

function mapClosure(row: GymClosure) {
  return {
    id: row.id,
    closureDate: row.closure_date,
    name: row.name,
    createdAt: row.created_at,
  };
}

export async function listGymClosures(ownerUserId: string) {
  const { data, error } = await getSupabaseAdmin()
    .from("gym_closures")
    .select("id,owner_user_id,closure_date,name,created_at")
    .eq("owner_user_id", ownerUserId)
    .order("closure_date", { ascending: true });

  if (error) throw new HttpError(500, "GYM_CLOSURES_LIST_FAILED", error.message);
  return (data as GymClosure[]).map(mapClosure);
}

export async function createGymClosure(ownerUserId: string, closureDate: string, name: string) {
  const { data, error } = await getSupabaseAdmin()
    .from("gym_closures")
    .insert({ owner_user_id: ownerUserId, closure_date: closureDate, name: name.trim() })
    .select("id,owner_user_id,closure_date,name,created_at")
    .single();

  if (error?.code === "23505") {
    throw new HttpError(409, "GYM_CLOSURE_EXISTS", "A closure is already set for this date.");
  }
  if (error || !data) throw new HttpError(500, "GYM_CLOSURE_CREATE_FAILED", error?.message ?? "Unable to add gym closure.");
  return mapClosure(data as GymClosure);
}

export async function deleteGymClosure(ownerUserId: string, closureId: string): Promise<void> {
  const { data, error } = await getSupabaseAdmin()
    .from("gym_closures")
    .delete()
    .eq("id", closureId)
    .eq("owner_user_id", ownerUserId)
    .select("id")
    .maybeSingle();

  if (error) throw new HttpError(500, "GYM_CLOSURE_DELETE_FAILED", error.message);
  if (!data) throw new HttpError(404, "GYM_CLOSURE_NOT_FOUND", "Gym closure not found.");
}
