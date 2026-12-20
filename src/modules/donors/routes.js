import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { getDatabase, isDemoDatabase } from "../../config/database.js";
import { validate } from "../../middleware/validate.js";
import { getPagination, getPaginationMetadata, paginationSchema } from "../../utils/pagination.js";
import { bloodGroupSchema } from "../../utils/validation.js";
import ApiError from "../../utils/ApiError.js";
import { getDistrict, getUpazilas, isValidLocation } from "../locations/locations.js";

const locationId = z.string().regex(/^[1-9]\d{0,5}$/);
const searchQuery = paginationSchema.extend({
  bloodGroup: bloodGroupSchema,
  districtId: locationId,
  upazilaId: locationId,
}).refine(({ districtId, upazilaId }) => isValidLocation(districtId, upazilaId));

const publicAvatar = /^https:\/\/(?:i\.ibb\.co|lh3\.googleusercontent\.com)\/[^\s\\]+$/;
const options = { timeoutMS: 2500 };

export function createDonorRouter(database = getDatabase) {
  const router = Router();
  const searchLimit = rateLimit({
    windowMs: 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false,
    message: { message: "Too many searches. Wait a minute and try again." },
  });

  router.get("/search", searchLimit, validate({ query: searchQuery }), async (_req, res) => {
    const { bloodGroup, districtId, upazilaId, page, limit } = res.locals.input.query;
    const { skip } = getPagination({ page, limit });
    const exactFields = {
      role: "donor", status: "active", donorSearchVisible: true,
      bloodGroup, district: districtId, upazila: upazilaId,
    };
    const profileImage = {
      image: { $type: "string", $regex: publicAvatar },
      $expr: { $eq: [{ $type: "$image" }, "string"] },
    };
    const filter = {
      ...exactFields,
      name: { $type: "string", $regex: /\S/ },
      // MongoDB equality also matches array elements. Only scalar consent and profile values qualify.
      $expr: { $and: [
        ...Object.entries(exactFields).map(([key, value]) => ({ $eq: ["$" + key, value] })),
        { $eq: [{ $type: "$name" }, "string"] },
      ] },
    };

    try {
      const db = database();
      filter.$or = isDemoDatabase(db)
        ? [profileImage, { demo: true, $expr: { $eq: ["$demo", true] } }]
        : [profileImage];
      if (!isDemoDatabase(db)) filter.demo = { $ne: true };
      const users = db.collection("user");
      const [rows, total] = await Promise.all([
        users.find(filter, {
          ...options, skip, limit, sort: { name: 1, _id: 1 }, projection: { _id: 0, name: 1, image: 1, demo: 1 },
        }).toArray(),
        users.countDocuments(filter, options),
      ]);
      const district = getDistrict(districtId).name;
      const upazila = getUpazilas(districtId).find(({ id }) => id === upazilaId).name;
      res.set("Cache-Control", "no-store").json({
        donors: rows.map(({ name, image, demo }) => ({
          name: name.replace(/\S+@\S+\.\S+/g, "").trim() || "Registered donor",
          image: typeof image === "string" && publicAvatar.test(image) ? image.split(/[?#]/, 1)[0] : null,
          ...(demo === true ? { demo: true } : {}), bloodGroup, district, upazila,
        })),
        pagination: getPaginationMetadata({ page, limit }, total),
      });
    } catch {
      throw new ApiError(503, "Donor search is temporarily unavailable. Try again shortly.");
    }
  });

  return router;
}
