import { collections } from "../../config/indexes.js";
import ApiError from "../../utils/ApiError.js";

export const applications = (db) => db.collection(collections.volunteerApplications);

export function nextTimestamp(user) {
  return new Date(Math.max(Date.now(), (user.updatedAt?.getTime() ?? 0) + 1));
}

function conflict() {
  throw new ApiError(409, "The account or application has changed. Refresh and try again.");
}

export async function applicationTransaction(db, operation) {
  try {
    return await db.client.withSession((session) =>
      session.withTransaction(() => operation({ session }), { timeoutMS: 5000 }));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error.code === 11000) conflict();
    throw new ApiError(503, "Volunteer application management is temporarily unavailable.");
  }
}

async function authorizeReviewer(db, reviewer, options) {
  // Share the lock used by administrator blocking so review cannot commit after the reviewer is blocked.
  await db.collection("administration").updateOne({ _id: "active-admins" },
    { $inc: { revision: 1 } }, { ...options, upsert: true });
  if (!await db.collection("user").findOne({ _id: reviewer, role: "admin", status: "active" }, options)) {
    throw new ApiError(403, "Administrator access is no longer active.");
  }
}

async function resolvePending(db, application, reviewer, status, reason, reviewSource, stamp, options) {
  const result = await applications(db).updateOne({ _id: application._id, status: "pending" }, {
    $set: { status, rejectionReason: reason, reviewedBy: reviewer, reviewSource, reviewedAt: stamp, updatedAt: stamp },
  }, options);
  if (!result.matchedCount) conflict();
}

export function reviewApplication(db, reviewer, id, status, reason = null) {
  return applicationTransaction(db, async (options) => {
    await authorizeReviewer(db, reviewer, options);
    const application = await applications(db).findOne({ _id: id }, options);
    if (!application) throw new ApiError(404, "Volunteer application not found.");
    if (application.status !== "pending") conflict();
    const users = db.collection("user");
    const applicant = await users.findOne({ _id: application.userId }, options);
    if (applicant?.role !== "donor") conflict();
    if (status === "approved" && applicant.status !== "active") {
      throw new ApiError(409, "Only active donor accounts can be approved.");
    }
    const stamp = nextTimestamp(applicant);
    // Serialize both review outcomes against submission, blocking and direct promotion.
    const changes = status === "approved" ? { role: "volunteer", updatedAt: stamp } : { updatedAt: stamp };
    const updated = await users.updateOne({ _id: applicant._id, role: "donor", status: applicant.status,
      updatedAt: applicant.updatedAt }, { $set: changes }, options);
    if (!updated.matchedCount) conflict();
    await resolvePending(db, application, reviewer, status, reason, "application-review", stamp, options);
  });
}

export function promoteUser(db, reviewer, targetId, role, projection) {
  return applicationTransaction(db, async (options) => {
    await authorizeReviewer(db, reviewer, options);
    const users = db.collection("user");
    const user = await users.findOne({ _id: targetId }, options);
    if (!user) throw new ApiError(404, "User not found.");
    if (user.role !== "donor" && !(user.role === "volunteer" && role === "admin")) conflict();
    if (role === "volunteer" && user.status !== "active") {
      throw new ApiError(409, "Only active donor accounts can receive volunteer privileges.");
    }

    const stamp = nextTimestamp(user);
    const promoted = await users.findOneAndUpdate({ _id: targetId, role: user.role, status: user.status,
      updatedAt: user.updatedAt }, { $set: { role, updatedAt: stamp } }, {
      ...options, projection, returnDocument: "after",
    });
    if (!promoted) conflict();

    const pending = await applications(db).findOne({ userId: targetId, status: "pending" }, options);
    if (pending) {
      const status = role === "volunteer" ? "approved" : "rejected";
      const reason = role === "admin" ? "Your account moved to the administration workspace." : null;
      await resolvePending(db, pending, reviewer, status, reason, "direct-promotion", stamp, options);
    }
    return promoted;
  });
}
