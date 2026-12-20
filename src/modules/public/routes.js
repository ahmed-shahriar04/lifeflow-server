import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { collections } from "../../config/indexes.js";
import { validate } from "../../middleware/validate.js";
import ApiError from "../../utils/ApiError.js";
import { districts } from "../locations/locations.js";

const contact = z.strictObject({
  submissionId: z.uuidv4(),
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().max(254).pipe(z.email()),
  subject: z.string().trim().min(3).max(120),
  message: z.string().trim().min(10).max(2000),
  website: z.string().max(200).optional(),
});

export function createPublicRouter(clientOrigins, database = getDatabase) {
  const router = Router();
  let cached;
  let validUntil = 0;
  let pending;

  router.get("/public/statistics", async (_req, res) => {
    if (Date.now() >= validUntil) {
      pending ??= Promise.resolve().then(() => database().collection("user")
        .countDocuments({ role: "donor", demo: { $ne: true } }, { timeoutMS: 1500 }))
        .then((registeredDonors) => {
          cached = { registeredDonors, supportedDistricts: districts.length };
          validUntil = Date.now() + 60_000;
          return cached;
        }).finally(() => { pending = undefined; });
      try {
        await pending;
      } catch {
        throw new ApiError(503, "Public statistics are temporarily unavailable.");
      }
    }

    try {
      const requests = database().collection(collections.donationRequests);
      const [pendingRequests, completedDonations] = await Promise.all([
        requests.countDocuments({ status: "pending", demo: { $ne: true } }, { timeoutMS: 1500 }),
        requests.countDocuments({ status: "done", demo: { $ne: true } }, { timeoutMS: 1500 }),
      ]);
      res.set("Cache-Control", "no-store").json({ ...cached, pendingRequests, completedDonations });
    } catch {
      throw new ApiError(503, "Public statistics are temporarily unavailable.");
    }
  });

  const spamLimit = {
    windowMs: 15 * 60 * 1000, standardHeaders: "draft-8", legacyHeaders: false,
    message: { message: "Too many messages. Try again later." },
  };

  router.post("/contact",
    (req, _res, next) => {
      if (!clientOrigins.includes(req.get("origin"))) throw new ApiError(403, "This origin cannot submit messages.");
      next();
    },
    rateLimit({ ...spamLimit, limit: 4 }),
    rateLimit({ ...spamLimit, limit: 40, keyGenerator: () => "contact" }),
    validate({ body: contact }),
    async (_req, res) => {
      const { submissionId, name, email, subject, message, website } = res.locals.input.body;
      if (website) return res.sendStatus(204);

      try {
        await database().collection("contactMessages").insertOne({
          _id: submissionId, name, email, subject, message, createdAt: new Date(),
        }, { timeoutMS: 2000 });
      } catch (error) {
        if (error.code === 11000) return res.sendStatus(204);
        throw new ApiError(503, "Your message could not be saved. Try again shortly.");
      }

      return res.sendStatus(204);
    },
  );

  return router;
}
