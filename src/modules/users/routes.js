import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { createAuthentication, hasCompleteProfile, requireActive, requireCompleteProfile } from "../../middleware/auth.js";
import { validate } from "../../middleware/validate.js";
import { bloodGroupSchema } from "../../utils/validation.js";
import ApiError from "../../utils/ApiError.js";
import { imageTypes, sizeLimit, uploadAvatar } from "../avatars/routes.js";
import { getDistrict, getUpazilas, isValidLocation } from "../locations/locations.js";
import { registerUserManagement } from "./management.js";

const locationId = z.string().regex(/^[1-9]\d{0,5}$/);
const profileInput = z.strictObject({
  name: z.string().trim().min(2).max(80),
  bloodGroup: bloodGroupSchema,
  district: locationId,
  upazila: locationId,
  donorSearchVisible: z.boolean().optional(),
  avatar: z.strictObject({
    type: z.enum([...imageTypes.keys()]),
    data: z.string().min(4).max(4 * Math.ceil(sizeLimit / 3)).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }).optional(),
}).refine(({ district, upazila }) => isValidLocation(district, upazila));

function presentProfile(user) {
  const { _id, name, email, image, bloodGroup, district, upazila, role, status } = user;
  return {
    id: _id.toHexString(), name, email, image, bloodGroup, district, upazila, role, status,
    districtName: getDistrict(district)?.name,
    upazilaName: getUpazilas(district).find(({ id }) => id === upazila)?.name,
    profileComplete: hasCompleteProfile(user),
    donorSearchVisible: role === "donor" && user.donorSearchVisible === true,
  };
}

export function createUsersRouter(authOrigin, database = getDatabase) {
  const router = Router();
  const authenticate = createAuthentication(authOrigin, database);
  const limits = {
    windowMs: 15 * 60 * 1000, standardHeaders: "draft-8", legacyHeaders: false,
    message: { message: "Too many profile updates. Try again later." },
  };

  router.get("/me", authenticate, requireActive, (_req, res) => {
    res.set("Cache-Control", "no-store").json(presentProfile(res.locals.user));
  });

  router.patch("/me", authenticate, requireActive, requireCompleteProfile,
    rateLimit({ ...limits, limit: 5 }),
    rateLimit({ ...limits, limit: 40, keyGenerator: () => "profile-writes" }),
    express.json({ limit: "3mb", inflate: false }),
    validate({ body: profileInput }),
    async (_req, res) => {
      const user = res.locals.user;
      const { avatar, name, bloodGroup, district, upazila, donorSearchVisible } = res.locals.input.body;
      const fields = { name, bloodGroup, district, upazila };
      if (donorSearchVisible !== undefined) {
        if (user.role !== "donor") throw new ApiError(403, "Only donors can change donor search visibility.");
        fields.donorSearchVisible = donorSearchVisible;
      }
      if (avatar) {
        const bytes = Buffer.from(avatar.data, "base64");
        if (bytes.toString("base64") !== avatar.data) throw new ApiError(400, "Invalid image encoding.");
        fields.image = await uploadAvatar(bytes, avatar.type);
      }
      fields.updatedAt = new Date(Math.max(Date.now(), (user.updatedAt?.getTime() ?? 0) + 1));
      const updated = await database().collection("user").findOneAndUpdate({
        _id: user._id, role: user.role, status: "active", updatedAt: user.updatedAt,
      }, { $set: fields }, {
        returnDocument: "after", timeoutMS: 2000,
        projection: { demo: 1, name: 1, email: 1, image: 1, bloodGroup: 1, district: 1, upazila: 1, role: 1, status: 1, donorSearchVisible: 1 },
      });
      if (!updated) throw new ApiError(409, "Your profile changed. Reload before saving again.");
      res.set("Cache-Control", "no-store").json(presentProfile(updated));
    });

  registerUserManagement(router, authenticate, database);
  return router;
}
