import { getDistrict } from "../locations/locations.js";
import { Router } from "express";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { getDatabase, isDemoDatabase } from "../../config/database.js";
import { collections } from "../../config/indexes.js";
import { defaultDonationStatus, donationStatuses } from "../../constants/statuses.js";
import { createAuthentication, requireActive, requireCompleteProfile, requireRoles } from "../../middleware/auth.js";
import { validate } from "../../middleware/validate.js";
import ApiError from "../../utils/ApiError.js";
import { getPagination, getPaginationMetadata } from "../../utils/pagination.js";
import {
  isOwner, loadPeople, permissions, presentDetails, presentManaged, presentPublic, privateFields, publicFields,
} from "./presentation.js";
import { donationFilters, donationInput, donationParams, publicDonationFilters, statusChange } from "./validation.js";

const emptyBody = z.strictObject({}).optional();
const options = { timeoutMS: 2500 };
const sort = { createdAt: -1, _id: -1 };

async function list(collection, filter, pagination, projection) {
  const { skip, limit } = getPagination(pagination);
  const [rows, total] = await Promise.all([
    collection.find(filter, { ...options, projection, sort, skip, limit }).toArray(),
    collection.countDocuments(filter, options),
  ]);
  return { rows, pagination: getPaginationMetadata(pagination, total) };
}

function noStore(res) {
  return res.set("Cache-Control", "no-store");
}

function checkVersion(req, row) {
  const supplied = req.get("If-Match");
  if (supplied && supplied !== JSON.stringify(row.updatedAt.toISOString())) {
    throw new ApiError(409, "This request changed. Reload it and try again.");
  }
}

function nextTimestamp(row) {
  return new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1));
}

function conflict() {
  throw new ApiError(409, "This request changed. Reload it and try again.");
}

export function createDonationRouter(authOrigin, database = getDatabase, includeFixtures = false) {
  const router = Router();
  const auth = [createAuthentication(authOrigin, database), requireActive, requireCompleteProfile];
  const management = requireRoles("admin", "volunteer");
  const donors = requireRoles("donor");
  const params = validate({ params: donationParams });
  const requests = () => database().collection(collections.donationRequests);

  async function find(res) {
    const id = new ObjectId(res.locals.input.params.id);
    const row = await requests().findOne({ _id: id }, { ...options, projection: privateFields });
    if (!row) throw new ApiError(404, "Donation request not found.");
    return row;
  }

  router.get("/", validate({ query: publicDonationFilters }), async (_req, res) => {
    const query = res.locals.input.query;
    const db = database();
    const filter = { status: "pending" };
    const evaluation = query.view === "evaluation";
    if (evaluation) filter.demo = true;
    else if (!includeFixtures && !isDemoDatabase(db)) filter.demo = { $ne: true };
    if (query.bloodGroup) filter.bloodGroup = query.bloodGroup;
    if (query.districtId) {
      const district = (includeFixtures || evaluation) && getDistrict(query.districtId);
      if (district) filter.$and = [{ $or: [
        { recipientDistrict: query.districtId }, { recipientDistrict: district.name, demo: true },
        { district: district.name, recipientDistrict: { $exists: false }, demo: true },
      ] }];
      else filter.recipientDistrict = query.districtId;
    }
    if (query.date) {
      const start = new Date(query.date + "T00:00:00Z");
      const end = new Date(start.getTime() + 86_400_000);
      filter.$or = [{ donationDate: query.date }, { donationDate: { $gte: start, $lt: end } }];
    }
    const data = await list(db.collection(collections.donationRequests), filter, query, publicFields);
    noStore(res).json({ requests: data.rows.map(presentPublic), pagination: data.pagination });
  });

  async function managedList(res, filter) {
    const { query } = res.locals.input;
    if (query.status) filter.status = query.status;
    const data = await list(requests(), filter, query, { ...publicFields, requesterId: 1, donorId: 1, updatedAt: 1, hospitalName: 1 });
    const people = await loadPeople(database(), data.rows.flatMap(({ requesterId, donorId, status }) => [requesterId, ["inprogress", "done"].includes(status) ? donorId : null]));
    noStore(res).json({
      requests: data.rows.map((row) => presentManaged(row, res.locals.user, people)),
      pagination: data.pagination,
    });
  }

  router.get("/mine", ...auth, donors, validate({ query: donationFilters }), async (_req, res) => {
    await managedList(res, { requesterId: res.locals.user._id });
  });

  router.get("/assigned", ...auth, donors, validate({ query: donationFilters }), async (_req, res) => {
    await managedList(res, { donorId: res.locals.user._id });
  });

  router.get("/mine/statistics", ...auth, donors, async (_req, res) => {
    const user = res.locals.user;
    const filter = { requesterId: user._id };
    const [groups, rows] = await Promise.all([
      requests().aggregate([
        { $match: filter },
        { $group: { _id: "$status", count: { $sum: 1 } } },
      ], options).toArray(),
      requests().find(filter, {
        ...options, sort, limit: 3, projection: { ...publicFields, requesterId: 1, donorId: 1, updatedAt: 1 },
      }).toArray(),
    ]);
    const counts = Object.fromEntries(donationStatuses.map((status) => [
      status, groups.find(({ _id }) => _id === status)?.count ?? 0,
    ]));
    const people = await loadPeople(database(), rows.filter(({ status }) => status === "inprogress").map(({ donorId }) => donorId));
    noStore(res).json({
      counts, total: groups.reduce((total, { count }) => total + count, 0),
      requests: rows.map((row) => presentManaged(row, user, people)),
    });
  });

  router.get("/manage", ...auth, management, validate({ query: donationFilters }), async (_req, res) => {
    await managedList(res, {});
  });

  router.post("/", ...auth, requireRoles("donor", "volunteer", "admin"), validate({ body: donationInput }), async (_req, res) => {
    const now = new Date();
    const result = await requests().insertOne({
      ...res.locals.input.body, requesterId: res.locals.user._id, donorId: null,
      status: defaultDonationStatus, createdAt: now, updatedAt: now,
      ...(res.locals.user.demo === true ? { demo: true } : {}),
    }, options);
    noStore(res).status(201).json({ id: result.insertedId.toHexString(), status: defaultDonationStatus });
  });

  router.get("/:id", ...auth, params, async (_req, res) => {
    const row = await find(res);
    const user = res.locals.user;
    if (row.status !== "pending" && !isOwner(row, user) && !row.donorId?.equals(user._id) &&
        user.role !== "admin" && user.role !== "volunteer") {
      throw new ApiError(404, "Donation request not found.");
    }
    const people = await loadPeople(database(), [row.requesterId, ["inprogress", "done"].includes(row.status) ? row.donorId : null]);
    noStore(res).json(presentDetails(row, user, people));
  });

  router.patch("/:id", ...auth, validate({ params: donationParams, body: donationInput }), async (req, res) => {
    const row = await find(res);
    if (!permissions(row, res.locals.user).edit) throw new ApiError(403, "You cannot edit this request.");
    checkVersion(req, row);
    const result = await requests().updateOne({ _id: row._id, updatedAt: row.updatedAt }, {
      $set: { ...res.locals.input.body, updatedAt: nextTimestamp(row) },
    }, options);
    if (!result.matchedCount) conflict();
    noStore(res).sendStatus(204);
  });

  router.delete("/:id", ...auth, params, async (req, res) => {
    const row = await find(res);
    if (!permissions(row, res.locals.user).remove) throw new ApiError(403, "You cannot delete this request.");
    checkVersion(req, row);
    const result = await requests().deleteOne({ _id: row._id, updatedAt: row.updatedAt }, options);
    if (!result.deletedCount) conflict();
    noStore(res).sendStatus(204);
  });

  router.post("/:id/confirm", ...auth, validate({ params: donationParams, body: emptyBody }), async (req, res) => {
    const row = await find(res);
    const user = res.locals.user;
    if (isOwner(row, user)) throw new ApiError(403, "You cannot confirm your own request.");
    if (!permissions(row, user).confirm) conflict();
    checkVersion(req, row);
    const result = await requests().updateOne({
      _id: row._id, requesterId: { $ne: user._id }, status: "pending", donorId: null, updatedAt: row.updatedAt,
    }, { $set: { donorId: user._id, status: "inprogress", updatedAt: nextTimestamp(row) } }, options);
    if (!result.matchedCount) conflict();
    noStore(res).sendStatus(204);
  });

  router.patch("/:id/status", ...auth, validate({ params: donationParams, body: statusChange }), async (req, res) => {
    const row = await find(res);
    const user = res.locals.user;
    if (!isOwner(row, user) && user.role !== "admin" && user.role !== "volunteer") {
      throw new ApiError(403, "You cannot change this request’s status.");
    }
    if (!permissions(row, user).changeStatus) conflict();
    checkVersion(req, row);
    const result = await requests().updateOne({
      _id: row._id, status: "inprogress", updatedAt: row.updatedAt,
    }, { $set: { status: res.locals.input.body.status, updatedAt: nextTimestamp(row) } }, options);
    if (!result.matchedCount) conflict();
    noStore(res).sendStatus(204);
  });

  return router;
}
