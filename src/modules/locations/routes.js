import { Router } from "express";
import { z } from "zod";
import { validate } from "../../middleware/validate.js";
import ApiError from "../../utils/ApiError.js";
import { districts, getDistrict, getUpazilas } from "./locations.js";

const router = Router();
const query = z.strictObject({ districtId: z.string().regex(/^[1-9]\d{0,5}$/) });

router.get("/districts", (_req, res) => res.json(districts));

router.get("/upazilas", validate({ query }), (_req, res) => {
  const { districtId } = res.locals.input.query;
  if (!getDistrict(districtId)) throw new ApiError(404, "District not found.");
  res.json(getUpazilas(districtId));
});

export default router;
