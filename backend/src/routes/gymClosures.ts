import { Router } from "express";
import { requireOwnerUserId } from "../lib/requestUser.js";
import { validateBody } from "../middleware/validate.js";
import { createGymClosure, deleteGymClosure, listGymClosures } from "../services/gymClosureService.js";
import { gymClosureSchema } from "../services/schemas.js";
import { HttpError } from "../lib/httpError.js";

export const gymClosuresRouter = Router();

gymClosuresRouter.get("/", async (req, res, next) => {
  try {
    res.json({ success: true, data: await listGymClosures(requireOwnerUserId(req)) });
  } catch (error) {
    next(error);
  }
});

gymClosuresRouter.post("/", validateBody(gymClosureSchema), async (req, res, next) => {
  try {
    const body = req.body as { closureDate: string; name: string };
    res.status(201).json({ success: true, data: await createGymClosure(requireOwnerUserId(req), body.closureDate, body.name) });
  } catch (error) {
    next(error);
  }
});

gymClosuresRouter.delete("/:id", async (req, res, next) => {
  try {
    const closureId = req.params.id;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(closureId)) {
      throw new HttpError(400, "INVALID_CLOSURE_ID", "Gym closure id is invalid.");
    }
    await deleteGymClosure(requireOwnerUserId(req), closureId);
    res.json({ success: true, data: { message: "Closure removed" } });
  } catch (error) {
    next(error);
  }
});
