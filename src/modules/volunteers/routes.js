import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { createAuthentication, hasCompleteProfile, requireActive, requireCompleteProfile, requireRoles } from "../../middleware/auth.js";
import { validate } from "../../middleware/validate.js";
import ApiError from "../../utils/ApiError.js";
import { getPagination, getPaginationMetadata, paginationSchema } from "../../utils/pagination.js";
import { objectIdSchema } from "../../utils/validation.js";
import { getLocationNames } from "../locations/locations.js";
import { applications, applicationTransaction, nextTimestamp, reviewApplication } from "./review.js";

const statuses = ["pending", "approved", "rejected"];
const submission = z.strictObject({
  motivation: z.string().trim().min(20).max(1500),
  experience: z.string().trim().max(1000).default(""),
  availability: z.enum(["weekdays", "weekends", "flexible"]),
  acceptedResponsibilities: z.literal(true),
});
const filters = paginationSchema.extend({
  status: z.enum(statuses).optional(),
  search: z.string().trim().min(1).max(80).optional(),
});
const params = z.strictObject({ id: objectIdSchema });
const rejectBody = z.strictObject({ reason: z.string().trim().min(3).max(350) });
const emptyBody = z.strictObject({}).optional();
const retryDelay = 24 * 60 * 60 * 1000;
const readOptions = { timeoutMS: 3000 };
const order = { createdAt: -1, _id: -1 };
const profileFields = { demo: 1, name: 1, email: 1, image: 1, role: 1, status: 1, bloodGroup: 1, district: 1, upazila: 1 };

function profile(user) {
  if (!user) return null;
  const { name, email, image, role, status, bloodGroup, district, upazila } = user;
  return { name, email, image, role, status, bloodGroup,
    ...getLocationNames(district, upazila, user.demo === true) };
}

function present(record) {
  const { _id, motivation, experience, availability, acceptedResponsibilities, status, createdAt,
    reviewedAt, rejectionReason, reviewSource } = record;
  return { id: _id.toHexString(), motivation, experience, availability, acceptedResponsibilities,
    status, createdAt, reviewedAt, rejectionReason, reviewSource };
}

function retryAt(record) {
  return record?.status === "rejected" ? new Date(record.reviewedAt.getTime() + retryDelay) : null;
}

export function createVolunteerRouter(authOrigin, database = getDatabase) {
  const router = Router();
  const member = [createAuthentication(authOrigin, database), requireActive, requireCompleteProfile];
  const admin = [...member, requireRoles("admin")];
  const donor = [...member, requireRoles("donor")];
  router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });

  router.post("/", ...donor, validate({ body: submission }), async (_req, res) => {
    const db = database();
    const requester = res.locals.user._id;
    const application = await applicationTransaction(db, async (options) => {
      const users = db.collection("user");
      const account = await users.findOne({ _id: requester, role: "donor", status: "active" }, options);
      if (!account || !hasCompleteProfile(account)) throw new ApiError(403, "Only active donors with complete profiles can apply.");
      const latest = await applications(db).findOne({ userId: requester }, { ...options, sort: order });
      if (latest?.status === "pending") throw new ApiError(409, "You already have a pending application.");
      if (latest?.status === "approved") throw new ApiError(409, "This account has already been approved.");
      if (retryAt(latest) > new Date()) throw new ApiError(429, "Wait 24 hours after review before applying again.");
      const stamp = nextTimestamp(account);
      await users.updateOne({ _id: requester }, { $set: { updatedAt: stamp } }, options);
      const fields = { ...res.locals.input.body, userId: requester, status: "pending", createdAt: stamp, updatedAt: stamp,
        ...(account.demo === true ? { demo: true } : {}) };
      const { insertedId } = await applications(db).insertOne(fields, options);
      return { _id: insertedId, ...fields };
    });
    res.status(201).json({ application: present(application) });
  });

  router.get("/mine", ...member, async (_req, res) => {
    const user = res.locals.user;
    const recent = await applications(database()).find({ userId: user._id }, readOptions).sort(order).limit(10).toArray();
    const nextEligibleAt = retryAt(recent[0]);
    const canApply = user.role === "donor" && !["pending", "approved"].includes(recent[0]?.status)
      && (!nextEligibleAt || nextEligibleAt <= new Date());
    res.json({ profile: profile(user), applications: recent.map(present), canApply, nextEligibleAt });
  });

  router.get("/statistics", ...admin, async (_req, res) => {
    const groups = await applications(database()).aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }], readOptions).toArray();
    const counts = Object.fromEntries(statuses.map((status) => [status, groups.find(({ _id }) => _id === status)?.count ?? 0]));
    res.json({ ...counts, total: Object.values(counts).reduce((total, count) => total + count, 0) });
  });

  router.get("/", ...admin, validate({ query: filters }), async (_req, res) => {
    const query = res.locals.input.query;
    const filter = query.status ? { status: query.status } : {};
    const db = database();
    const { skip, limit } = getPagination(query);
    const withApplicant = [
      { $lookup: { from: "user", localField: "userId", foreignField: "_id", as: "applicant",
        pipeline: [{ $project: profileFields }] } },
      { $lookup: { from: "user", let: { email: { $cond: [
        { $and: [{ $eq: ["$demo", true] }, { $eq: [{ $type: "$userId" }, "missing"] }, { $eq: [{ $type: "$applicantEmail" }, "string"] }] },
        "$applicantEmail", null,
      ] } }, pipeline: [
        { $match: { $expr: { $and: [{ $ne: ["$$email", null] }, { $eq: ["$email", "$$email"] }] } } },
        { $project: profileFields }, { $limit: 1 },
      ], as: "importedApplicant" } },
      { $set: { applicant: { $ifNull: [{ $first: "$applicant" }, { $first: "$importedApplicant" }] } } },
    ];
    const pipeline = [{ $match: filter }, { $sort: order }];
    if (query.search) {
      const literal = new RegExp(RegExp.escape(query.search), "i");
      pipeline.push(...withApplicant, { $match: { $or: [{ "applicant.name": literal }, { "applicant.email": literal }] } });
    }
    pipeline.push({ $facet: {
      rows: [{ $skip: skip }, { $limit: limit }, ...(query.search ? [] : withApplicant)],
      totals: [{ $count: "total" }],
    } });
    const { rows, totals } = await applications(db).aggregate(pipeline, readOptions).next();
    res.json({ applications: rows.map((row) => ({ ...present(row), applicant: profile(row.applicant), reviewable: row.userId instanceof ObjectId })),
      pagination: getPaginationMetadata(query, totals[0]?.total ?? 0) });
  });

  router.get("/:id", ...member, validate({ params }), async (_req, res) => {
    const db = database();
    const user = res.locals.user;
    const _id = new ObjectId(res.locals.input.params.id);
    const isAdmin = user.role === "admin";
    const record = await applications(db).findOne(isAdmin ? { _id } : { _id, userId: user._id }, readOptions);
    if (!record) throw new ApiError(404, "Volunteer application not found.");
    const applicant = isAdmin ? await db.collection("user").findOne({ _id: record.userId },
      { ...readOptions, projection: profileFields }) : user;
    res.json({ application: { ...present(record), applicant: profile(applicant) } });
  });

  router.patch("/:id/approve", ...admin, validate({ params, body: emptyBody }), async (_req, res) => {
    await reviewApplication(database(), res.locals.user._id, new ObjectId(res.locals.input.params.id), "approved");
    res.sendStatus(204);
  });

  router.patch("/:id/reject", ...admin, validate({ params, body: rejectBody }), async (_req, res) => {
    const { params: { id }, body: { reason } } = res.locals.input;
    await reviewApplication(database(), res.locals.user._id, new ObjectId(id), "rejected", reason);
    res.sendStatus(204);
  });

  return router;
}
