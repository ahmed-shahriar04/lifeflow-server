import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { handleError, notFound } from "./middleware/errors.js";
import { createChatRouter } from "./modules/ai/routes.js";
import { createAvatarRouter } from "./modules/avatars/routes.js";
import { createDonationRouter } from "./modules/donations/routes.js";
import { createDashboardRouter } from "./modules/dashboard/routes.js";
import { createDonorRouter } from "./modules/donors/routes.js";
import { createFundingRouter, createStripeWebhook } from "./modules/funding/routes.js";
import { stripeConfiguration } from "./modules/funding/stripe.js";
import locationRouter from "./modules/locations/routes.js";
import { createPublicRouter } from "./modules/public/routes.js";
import { createVolunteerRouter } from "./modules/volunteers/routes.js";
import { createUsersRouter } from "./modules/users/routes.js";
import { createHealthRouter } from "./routes/health.js";
import ApiError from "./utils/ApiError.js";

export function createApp({ clientOrigins, authOrigin, prepareDatabase, trustProxy = false, includeFixtures = false, app = express() }) {
  app.disable("x-powered-by");
  app.set("trust proxy", trustProxy);
  app.use(helmet());
  app.use(cors({ origin: clientOrigins }));
  const stripe = stripeConfiguration();
  async function initializeDatabase() {
    try {
      if (!await prepareDatabase()) throw new Error();
    } catch {
      throw new ApiError(503, "Database is temporarily unavailable.");
    }
  }
  app.use("/api/webhooks", createStripeWebhook(undefined, stripe, prepareDatabase && initializeDatabase));
  app.use("/api", rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 100,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { message: "Too many requests. Try again later." },
  }));
  app.get("/", (_req, res) => {
    res.set("Cache-Control", "no-store").json({
      service: "LifeFlow API",
      health: "/api/health",
      readiness: "/api/health/ready",
    });
  });
  app.use("/api", createHealthRouter(prepareDatabase));
  if (prepareDatabase) {
    app.use([
      "/api/users", "/api/donation-requests", "/api/dashboard", "/api/donors",
      "/api/fundings", "/api/volunteer-applications", "/api/public/statistics", "/api/contact",
    ], async (_req, _res, next) => {
      await initializeDatabase();
      next();
    });
  }
  app.use("/api/users", createUsersRouter(authOrigin));
  app.use(express.json({ limit: "100kb" }));
  app.use("/api/ai", createChatRouter());
  app.use("/api/locations", locationRouter);
  app.use("/api/uploads/avatar", createAvatarRouter(clientOrigins));
  app.use("/api/donation-requests", createDonationRouter(authOrigin, undefined, includeFixtures));
  app.use("/api/volunteer-applications", createVolunteerRouter(authOrigin));
  app.use("/api/dashboard", createDashboardRouter(authOrigin));
  app.use("/api/donors", createDonorRouter(undefined, includeFixtures));
  app.use("/api/fundings", createFundingRouter(authOrigin, undefined, stripe));
  app.use("/api", createPublicRouter(clientOrigins));
  app.use(notFound);
  app.use(handleError);

  return app;
}
