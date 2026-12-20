import { ObjectId } from "mongodb";
import express from "express";
import { z } from "zod";
import { requireActive, requireCompleteProfile, requireRoles } from "../../middleware/auth.js";
import { validate } from "../../middleware/validate.js";
import { promoteUser } from "../volunteers/review.js";
import ApiError from "../../utils/ApiError.js";
import { objectIdSchema, userStatusSchema } from "../../utils/validation.js";
import { getPagination, getPaginationMetadata, paginationSchema } from "../../utils/pagination.js";

const filters = paginationSchema.extend({ status: userStatusSchema.optional(), search: z.string().trim().min(1).max(80).optional() });
const params = z.strictObject({ id: objectIdSchema });
const statusInput = z.strictObject({ status: userStatusSchema });
const roleInput = z.strictObject({ role: z.enum(["volunteer", "admin"]) });
const projection = { name: 1, email: 1, image: 1, bloodGroup: 1, createdAt: 1, role: 1, status: 1 };
const timeout = { timeoutMS: 2500 };

function present({ _id, name, email, image, role, status, bloodGroup, createdAt }, actor) {
  return { id: _id.toHexString(), name, email, image, role, status, bloodGroup: bloodGroup ?? null, createdAt: createdAt?.toISOString() ?? null, isSelf: _id.equals(actor._id) };
}

function conflict() {
  throw new ApiError(409, "This account changed. Refresh the table before trying again.");
}

async function blockAdmin(db, actor, target, filter, changes) {
  if (target._id.equals(actor._id)) throw new ApiError(403, "You cannot block your own administrator account.");

  try {
    return await db.client.withSession((session) => session.withTransaction(async () => {
      // Serialize administrator blocks before checking the current actor and active admin count.
      await db.collection("administration").updateOne({ _id: "active-admins" },
        { $inc: { revision: 1 } }, { upsert: true, session });
      const users = db.collection("user");
      const authorized = await users.findOne({ _id: actor._id, role: "admin", status: "active" }, { session });
      if (!authorized) throw new ApiError(403, "Administrator access is no longer active.");
      if (await users.countDocuments({ role: "admin", status: "active" }, { session, limit: 2 }) < 2) {
        throw new ApiError(409, "At least one administrator must remain active.");
      }
      const updated = await users.findOneAndUpdate(filter, { $set: changes }, {
        projection, returnDocument: "after", session,
      });
      if (!updated) conflict();
      return updated;
    }, { timeoutMS: 5000 }));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error.code === 11000) conflict();
    throw new ApiError(503, "Administrator blocking is temporarily unavailable.");
  }
}

export function registerUserManagement(router, authenticate, database) {
  const admins = [authenticate, requireActive, requireCompleteProfile, requireRoles("admin")];

  router.get("/", ...admins, validate({ query: filters }), async (_req, res) => {
    const query = res.locals.input.query;
    const filter = query.status ? { status: query.status } : {};
    if (query.search) {
      const literal = new RegExp(RegExp.escape(query.search), "i");
      filter.$or = [{ name: literal }, { email: literal }];
    }
    const users = database().collection("user");
    const { skip, limit } = getPagination(query);
    const [rows, total] = await Promise.all([
      users.find(filter, { ...timeout, projection, sort: { createdAt: -1, _id: -1 }, skip, limit }).toArray(),
      users.countDocuments(filter, timeout),
    ]);
    res.set("Cache-Control", "no-store").json({
      users: rows.map((row) => present(row, res.locals.user)),
      pagination: getPaginationMetadata(query, total),
    });
  });

  function registerUpdate(field, schema) {
    router.patch("/:id/" + field, ...admins, express.json({ limit: "16kb", inflate: false }),
      validate({ params, body: schema }), async (_req, res) => {
      const db = database();
      const users = db.collection("user");
      const actor = res.locals.user;
      const _id = new ObjectId(res.locals.input.params.id);
      if (field === "role") {
        const updated = await promoteUser(db, actor._id, _id, res.locals.input.body.role, projection);
        return res.set("Cache-Control", "no-store").json(present(updated, actor));
      }
      const target = await users.findOne({ _id }, { ...timeout, projection: { ...projection, updatedAt: 1 } });
      if (!target) throw new ApiError(404, "User not found.");
      const next = res.locals.input.body[field];
      if (target[field] === next) conflict();
      if (field === "status" && !["active", "blocked"].includes(target.status)) conflict();

      const filter = { _id, role: target.role, status: target.status, updatedAt: target.updatedAt };
      const changes = { [field]: next, updatedAt: new Date(Math.max(Date.now(), (target.updatedAt?.getTime() ?? 0) + 1)) };
      const updated = field === "status" && target.role === "admin" && next === "blocked"
        ? await blockAdmin(db, actor, target, filter, changes)
        : await users.findOneAndUpdate(filter, { $set: changes }, { ...timeout, projection, returnDocument: "after" });
      if (!updated) conflict();
      res.set("Cache-Control", "no-store").json(present(updated, actor));
    });
  }

  registerUpdate("status", statusInput);
  registerUpdate("role", roleInput);
}
