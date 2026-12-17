import { Router } from "express";
import { createAuthentication, hasCompleteProfile, requireActive } from "../../middleware/auth.js";

export function createUsersRouter(authOrigin) {
  const router = Router();

  router.get("/me", createAuthentication(authOrigin), requireActive, (_req, res) => {
    const { _id, name, email, image, bloodGroup, district, upazila, role, status } = res.locals.user;
    res.set("Cache-Control", "no-store").json({
      id: _id.toHexString(), name, email, image, bloodGroup, district, upazila, role, status,
      profileComplete: hasCompleteProfile(res.locals.user),
    });
  });

  return router;
}
