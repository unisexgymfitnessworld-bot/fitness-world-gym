import type { NextFunction, Response } from "express";
import { HttpError } from "../lib/httpError.js";
import { getSupabaseAdmin, getSupabaseAuthClient } from "../lib/supabase.js";
import { assertTrainerAllowed } from "../lib/trainerAccess.js";
import type { AuthenticatedRequest } from "../types/index.js";

export async function authMiddleware(req: AuthenticatedRequest, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;

    if (!token) {
      throw new HttpError(401, "UNAUTHORIZED", "Missing bearer token");
    }

    const { data, error } = await getSupabaseAuthClient().auth.getUser(token);
    if (error || !data.user) {
      throw new HttpError(401, "UNAUTHORIZED", "Invalid or expired session");
    }

    assertTrainerAllowed(data.user);
    req.authUser = data.user;
    if (data.user.app_metadata?.role === "developer") {
      req.workspaceOwnerUserId = data.user.id;
    } else {
      const { data: membership, error: workspaceError } = await getSupabaseAdmin()
        .from("trainer_workspace_members")
        .select("workspace_owner_user_id")
        .eq("user_id", data.user.id)
        .maybeSingle();
      if (workspaceError) {
        throw new HttpError(503, "WORKSPACE_UNAVAILABLE", "The shared gym workspace could not be loaded. Please try again shortly.");
      } else {
        req.workspaceOwnerUserId = membership?.workspace_owner_user_id ?? data.user.id;
      }
    }
    next();
  } catch (error) {
    next(error);
  }
}
