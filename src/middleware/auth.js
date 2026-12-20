import { createRemoteJWKSet, jwtVerify } from "jose";
import { ObjectId } from "mongodb";
import { getDatabase } from "../config/database.js";
import { roles } from "../constants/roles.js";
import { bloodGroups } from "../constants/bloodGroups.js";
import { isValidLocation } from "../modules/locations/locations.js";
import ApiError from "../utils/ApiError.js";
import { objectIdSchema } from "../utils/validation.js";

export function hasCompleteProfile(user) {
  return (user.demo === true || (typeof user.image === "string" && user.image.startsWith("https://"))) &&
    bloodGroups.includes(user.bloodGroup) && isValidLocation(user.district, user.upazila);
}

export function createAuthentication(authOrigin, database = getDatabase) {
  const jwks = createRemoteJWKSet(new URL("/api/auth/jwks", authOrigin), {
    timeoutDuration: 3_000,
    cooldownDuration: 5_000,
    cacheMaxAge: 300_000,
  });

  return async (req, res, next) => {
    const authorization = req.get("authorization") ?? "";
    const match = authorization.length <= 4096 && /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i.exec(authorization);
    if (!match) throw new ApiError(401, "Sign in to continue.");

    let payload;
    try {
      ({ payload } = await jwtVerify(match[1], jwks, {
        algorithms: ["EdDSA"],
        issuer: authOrigin,
        audience: "lifeflow-api",
        requiredClaims: ["sub", "sid", "iat", "exp"],
        maxTokenAge: "5m",
        clockTolerance: 5,
      }));
    } catch (error) {
      if (!error.code || ["ERR_JWKS_TIMEOUT", "ERR_JOSE_GENERIC", "ERR_JWKS_INVALID"].includes(error.code)) {
        throw new ApiError(503, "Authentication is temporarily unavailable.");
      }
      throw new ApiError(401, "Invalid or expired access token.");
    }

    if (!objectIdSchema.safeParse(payload.sub).success || !objectIdSchema.safeParse(payload.sid).success) {
      throw new ApiError(401, "Invalid access token.");
    }

    const userId = new ObjectId(payload.sub);
    let session, user;
    try {
      const db = database();
      [session, user] = await Promise.all([
        db.collection("session").findOne({
          _id: new ObjectId(payload.sid), userId, expiresAt: { $gt: new Date() },
        }, { projection: { _id: 1 }, timeoutMS: 2_000 }),
        db.collection("user").findOne({ _id: userId }, {
          projection: { demo: 1, name: 1, email: 1, image: 1, bloodGroup: 1, district: 1, upazila: 1, role: 1, status: 1, updatedAt: 1, donorSearchVisible: 1 },
          timeoutMS: 2_000,
        }),
      ]);
    } catch {
      throw new ApiError(503, "Authentication is temporarily unavailable.");
    }

    if (!session || !user) throw new ApiError(401, "Session expired. Sign in again.");
    res.locals.user = user;
    next();
  };
}

export function requireActive(_req, res, next) {
  if (res.locals.user.status !== "active" || !roles.includes(res.locals.user.role)) {
    throw new ApiError(403, "This account cannot access LifeFlow.");
  }
  next();
}

export function requireCompleteProfile(_req, res, next) {
  if (!hasCompleteProfile(res.locals.user)) throw new ApiError(403, "Complete your donation profile to continue.");
  next();
}

export function requireRoles(...allowedRoles) {
  return (_req, res, next) => {
    if (!allowedRoles.includes(res.locals.user.role)) {
      throw new ApiError(403, "You do not have access to this resource.");
    }
    next();
  };
}
