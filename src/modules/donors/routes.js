import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { getDatabase, isDemoDatabase } from "../../config/database.js";
import { validate } from "../../middleware/validate.js";
import { getPagination, getPaginationMetadata, paginationSchema } from "../../utils/pagination.js";
import { bloodGroupSchema } from "../../utils/validation.js";
import ApiError from "../../utils/ApiError.js";
import { districts, getDistrict, getLocationNames, getUpazilas, isValidLocation } from "../locations/locations.js";

const locationPairs = districts.flatMap(({ id }) => getUpazilas(id).map((upazila) => id + ":" + upazila.id));
const fixtureLocationPairs = districts.flatMap((district) =>
  getUpazilas(district.id).map((upazila) => district.name + ":" + upazila.name));
const locationId = z.string().regex(/^[1-9]\d{0,5}$/);
const searchQuery = paginationSchema.extend({
  view: z.literal("evaluation").optional(),
  bloodGroup: bloodGroupSchema.optional(),
  districtId: locationId.optional(),
  upazilaId: locationId.optional(),
}).refine(({ bloodGroup, districtId, upazilaId }) =>
  (!bloodGroup && !districtId && !upazilaId) || Boolean(bloodGroup && isValidLocation(districtId, upazilaId)));
const fieldString = (field) => ({ $convert: { input: "$" + field, to: "string", onNull: "", onError: "" } });
const locationPair = { $concat: [fieldString("district"), ":", fieldString("upazila")] };
const publicLocations = { $in: [locationPair, locationPairs] };

const publicAvatar = /^https:\/\/(?:i\.ibb\.co|lh3\.googleusercontent\.com)\/[^\s\\]+$/;
const options = { timeoutMS: 2500 };

export function createDonorRouter(database = getDatabase, includeFixtures = false) {
  const router = Router();
  const searchLimit = rateLimit({
    windowMs: 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false,
    message: { message: "Too many searches. Wait a minute and try again." },
  });

  router.get("/search", searchLimit, validate({ query: searchQuery }), async (_req, res) => {
    const { bloodGroup, districtId, upazilaId, page, limit, view } = res.locals.input.query;
    const evaluation = view === "evaluation";
    const allowFixtureNames = includeFixtures || evaluation;
    const { skip } = getPagination({ page, limit });
    const exactFields = {
      role: "donor", status: "active", donorSearchVisible: true,
      ...(bloodGroup ? { bloodGroup } : {}),
    };
    const profileImage = {
      image: { $type: "string", $regex: publicAvatar },
      $expr: { $eq: [{ $type: "$image" }, "string"] },
    };
    const selectedPair = bloodGroup ? districtId + ":" + upazilaId : null;
    const fixturePairs = selectedPair
      ? [getDistrict(districtId).name + ":" + getUpazilas(districtId).find(({ id }) => id === upazilaId).name]
      : fixtureLocationPairs;
    const canonicalLocation = selectedPair ? { $eq: [locationPair, selectedPair] } : publicLocations;
    const locationFilter = allowFixtureNames ? { $or: [
      canonicalLocation, { $and: [{ $eq: ["$demo", true] }, { $in: [locationPair, fixturePairs] }] },
    ] } : canonicalLocation;
    const filter = {
      ...exactFields,
      ...(!bloodGroup && { bloodGroup: { $in: bloodGroupSchema.options } }),
      name: { $type: "string", $regex: /\S/ },
      // MongoDB equality also matches array elements. Only scalar consent and profile values qualify.
      $expr: { $and: [
        ...Object.entries(exactFields).map(([key, value]) => ({ $eq: ["$" + key, value] })),
        { $eq: [{ $type: "$name" }, "string"] },
        locationFilter,
        ...["bloodGroup", "district", "upazila"].map((field) => ({ $eq: [{ $type: "$" + field }, "string"] })),
      ] },
    };

    try {
      const db = database();
      const showFixtures = evaluation || includeFixtures || isDemoDatabase(db);
      filter.$or = showFixtures
        ? [profileImage, { demo: true, $expr: { $eq: ["$demo", true] } }]
        : [profileImage];
      if (evaluation) filter.demo = true;
      else if (!showFixtures) filter.demo = { $ne: true };
      const users = db.collection("user");
      const [rows, total] = await Promise.all([
        users.find(filter, {
          ...options, skip, limit, sort: { name: 1, _id: 1 }, projection: { _id: 0, name: 1, image: 1, demo: 1, bloodGroup: 1, district: 1, upazila: 1 },
        }).toArray(),
        users.countDocuments(filter, options),
      ]);
      res.set("Cache-Control", "no-store").json({
        donors: rows.map(({ name, image, demo, bloodGroup, district, upazila }) => ({
          name: name.replace(/\S+@\S+\.\S+/g, "").trim() || "Registered donor",
          image: typeof image === "string" && publicAvatar.test(image) ? image.split(/[?#]/, 1)[0] : null,
          ...(demo === true ? { demo: true } : {}), bloodGroup,
          ...getLocationNames(district, upazila, allowFixtureNames && demo === true),
        })),
        pagination: getPaginationMetadata({ page, limit }, total),
      });
    } catch {
      throw new ApiError(503, "Donor search is temporarily unavailable. Try again shortly.");
    }
  });

  return router;
}
