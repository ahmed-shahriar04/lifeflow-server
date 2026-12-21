import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { createAuthentication, requireActive, requireCompleteProfile } from "../../middleware/auth.js";
import { validate } from "../../middleware/validate.js";
import ApiError from "../../utils/ApiError.js";
import { getPagination, getPaginationMetadata, paginationSchema } from "../../utils/pagination.js";
import { fundingCollection, matchesCheckout, options, reconcileStripeEvent, verifiedPayment } from "./records.js";
import { checkoutInput, currency, provider, sessionIdSchema, stripeConfiguration } from "./stripe.js";

const params = z.strictObject({ sessionId: sessionIdSchema });
const historyQuery = paginationSchema.extend({ mode: z.enum(["live", "test"]).optional() });
const oneHour = 60 * 60;
const retryWindow = 25 * 60 * 1000;
const safeStatus = ["pending", "paid", "failed", "expired", "refunded"];

function noStore(res) {
  return res.set("Cache-Control", "no-store");
}

async function findOrCreate(fundings, userId, requestId, amountMinor, liveMode) {
  const query = { userId, checkoutKey: requestId };
  try {
    return await fundings.findOneAndUpdate(query, {
      $setOnInsert: {
        ...query, amountMinor, currency, liveMode, paymentProvider: provider, paymentReference: null,
        paymentStatus: "pending", createdAt: new Date(), updatedAt: new Date(),
      },
    }, { ...options, upsert: true, returnDocument: "after" });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return fundings.findOne(query, options);
  }
}

export function createFundingRouter(authOrigin, database = getDatabase, config = stripeConfiguration()) {
  const router = Router();
  const auth = [createAuthentication(authOrigin, database), requireActive, requireCompleteProfile];
  const live = config.live === true;
  const available = Boolean(config.stripe && config.webhookSecret && config.bounds
    && (!live || URL.parse(authOrigin)?.protocol === "https:"));
  const limitCheckout = rateLimit({
    windowMs: 60_000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false,
    keyGenerator: (_req, res) => res.locals.user._id.toHexString(),
    message: { message: "Too many checkout attempts. Wait a minute and try again." },
  });

  router.get("/", ...auth, validate({ query: historyQuery }), async (_req, res) => {
    const db = database();
    const fundings = fundingCollection(db);
    const query = res.locals.input.query;
    if (query.mode && !["admin", "volunteer"].includes(res.locals.user.role)) {
      throw new ApiError(403, "Only staff can select a funding history mode.");
    }
    const historyLive = query.mode ? query.mode === "live" : live;
    const verified = verifiedPayment(historyLive);
    const { skip, limit } = getPagination(query);
    const [rows, total, statistics] = await Promise.all([
      fundings.find(verified, {
        ...options, sort: { paidAt: -1, _id: -1 }, skip, limit,
        projection: { _id: 0, userId: 1, amountMinor: 1, currency: 1, paidAt: 1 },
      }).toArray(),
      fundings.countDocuments(verified, options),
      fundings.aggregate([
        { $match: { ...verified, currency } },
        { $group: { _id: "$userId", amountMinor: { $sum: "$amountMinor" }, contributions: { $sum: 1 } } },
        { $group: { _id: null, amountMinor: { $sum: "$amountMinor" },
          contributions: { $sum: "$contributions" }, contributors: { $sum: 1 } } },
        { $project: { _id: 0, amountMinor: 1, contributions: 1, contributors: 1 } },
      ], options).next(),
    ]);
    const names = rows.length ? await db.collection("user").find(
      { _id: { $in: rows.map(({ userId }) => userId) } }, { ...options, projection: { name: 1 } },
    ).toArray() : [];
    const people = new Map(names.map(({ _id, name }) => [_id.toHexString(), name]));
    noStore(res).json({
      contributions: rows.map(({ userId, amountMinor, currency, paidAt }) => ({
        contributorName: people.get(userId?.toHexString?.())?.replace(/\S+@\S+\.\S+/g, "").trim() || "Contributor",
        amountMinor, currency, paidAt,
      })),
      historyLive,
      checkout: { available, live, currency, ...(config.bounds ?? {}) },
      pagination: getPaginationMetadata(query, total),
      statistics: { currency, ...(statistics ?? { amountMinor: 0, contributions: 0, contributors: 0 }) },
    });
  });

  router.post("/checkout", ...auth, limitCheckout, validate({ body: checkoutInput }), async (_req, res) => {
    if (!available) throw new ApiError(503, "Stripe checkout is unavailable.");
    const { requestId, amount: amountMinor, live: expectedLive = false } = res.locals.input.body;
    if (expectedLive !== live) throw new ApiError(409, "Stripe payment mode changed. Reload the funding page.");
    const { minMinor, maxMinor } = config.bounds;
    if (amountMinor < minMinor || amountMinor > maxMinor) throw new ApiError(400, "The contribution is outside the allowed range.");

    const fundings = fundingCollection(database());
    const record = await findOrCreate(fundings, res.locals.user._id, requestId, amountMinor, live);
    if (!record) throw new ApiError(503, "Checkout could not be prepared. Retry the same contribution.");
    if ((record.liveMode === true) !== live || record.amountMinor !== amountMinor || record.currency !== currency || record.paymentStatus !== "pending" ||
        (!record.paymentReference && Date.now() - record.createdAt.getTime() >= retryWindow)) {
      throw new ApiError(409, "This checkout attempt cannot be reused. Start a new contribution.");
    }

    let session;
    const internalId = record._id.toHexString();
    try {
      session = record.paymentReference
        ? await config.stripe.checkout.sessions.retrieve(record.paymentReference)
        : await config.stripe.checkout.sessions.create({
          mode: "payment",
          allowed_payment_method_types: ["card"],
          client_reference_id: internalId,
          metadata: { lifeflow: "funding", fundingId: internalId },
          line_items: [{
            quantity: 1, price_data: { currency, unit_amount: amountMinor, product_data: { name: live ? "LifeFlow contribution" : "LifeFlow test contribution" } },
          }],
          expires_at: Math.floor(record.createdAt.getTime() / 1000) + oneHour,
          success_url: authOrigin + "/funding/success?session_id={CHECKOUT_SESSION_ID}",
          cancel_url: authOrigin + "/funding/cancel",
        }, { idempotencyKey: "lifeflow-funding-" + internalId });
    } catch (error) {
      if ([400, 401, 403].includes(error.statusCode)) {
        throw new ApiError(503, "Stripe checkout is unavailable.");
      }
      throw new ApiError(503, "Stripe checkout could not be reached. Retry the same contribution.");
    }

    if (!matchesCheckout(session, record)) throw new ApiError(503, "Stripe checkout could not be verified.");
    if (session.status !== "open") throw new ApiError(409, "This checkout is no longer open.");
    const destination = URL.parse(session.url ?? "");
    if (destination?.origin !== "https://checkout.stripe.com" || destination.username || destination.password) {
      throw new ApiError(503, "Stripe checkout is unavailable.");
    }
    const bound = await fundings.updateOne({
      _id: record._id, $or: [{ paymentReference: null }, { paymentReference: session.id }],
    }, { $set: { paymentReference: session.id, updatedAt: new Date() } }, options);
    if (!bound.matchedCount) throw new ApiError(409, "This checkout changed. Refresh before trying again.");
    noStore(res).json({ url: destination.href });
  });

  router.get("/checkout/:sessionId", ...auth, validate({ params }), async (_req, res) => {
    const { sessionId } = res.locals.input.params;
    const payment = await fundingCollection(database()).findOne({
      paymentReference: sessionId, paymentProvider: provider, userId: res.locals.user._id,
    }, { ...options, projection: { _id: 0, amountMinor: 1, currency: 1, paymentStatus: 1 } });
    if (!payment || !safeStatus.includes(payment.paymentStatus)) throw new ApiError(404, "Checkout not found.");
    noStore(res).json(payment);
  });

  return router;
}

export function createStripeWebhook(database = getDatabase, config = stripeConfiguration(), prepareDatabase) {
  const router = Router();
  router.post("/stripe", express.raw({ type: "application/json", limit: "256kb", inflate: false }), async (req, res) => {
    if (!config.stripe || !config.webhookSecret) throw new ApiError(503, "Stripe webhook is unavailable.");
    const signature = req.get("Stripe-Signature");
    if (!signature || !Buffer.isBuffer(req.body)) throw new ApiError(400, "Stripe signature is missing or invalid.");
    let event;
    try {
      event = config.stripe.webhooks.constructEvent(req.body, signature, config.webhookSecret);
    } catch {
      throw new ApiError(400, "Stripe signature is missing or invalid.");
    }
    await prepareDatabase?.();
    await reconcileStripeEvent(database(), event, config.live === true);
    noStore(res).json({ received: true });
  });
  return router;
}
