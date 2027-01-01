import type { Request } from "express";
import { HttpError } from "./httpError.js";
import type { AuthenticatedRequest } from "../types/index.js";

export function requireOwnerUserId(req: Request): string {
  const authenticatedRequest = req as AuthenticatedRequest;
  const userId = authenticatedRequest.workspaceOwnerUserId ?? authenticatedRequest.authUser?.id;
  if (!userId) {
    throw new HttpError(401, "UNAUTHORIZED", "Missing trainer session");
  }
  return userId;
}
