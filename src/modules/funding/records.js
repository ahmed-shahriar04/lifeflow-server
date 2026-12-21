import { ObjectId } from "mongodb";
import { collections } from "../../config/indexes.js";
import ApiError from "../../utils/ApiError.js";
import { objectIdSchema } from "../../utils/validation.js";
import { provider, sessionIdSchema, stripeLiveMode } from "./stripe.js";

export const options = { timeoutMS: 2500 };
export function verifiedPayment(live) {
  return {
    paymentProvider: provider,
    paymentStatus: "paid",
    paymentReference: live ? /^cs_live_/ : /^cs_test_/,
    paidAt: { $type: "date" },
  };
}

export function fundingCollection(db) {
  return db.collection(collections.fundings);
}

export async function fundingTotals(db) {
  const totals = await fundingCollection(db).aggregate([
    { $match: verifiedPayment(stripeLiveMode()) },
    { $group: { _id: "$currency", amountMinor: { $sum: "$amountMinor" } } },
    { $sort: { _id: 1 } },
  ], options).toArray();

  return totals.map(({ _id, amountMinor }) => ({ currency: _id, amountMinor }));
}

export function matchesCheckout(session, record) {
  const live = record.liveMode === true;
  return session.object === "checkout.session" && session.livemode === live && session.mode === "payment"
    && sessionIdSchema.safeParse(session.id).success
    && session.id.startsWith(live ? "cs_live_" : "cs_test_")
    && session.metadata?.lifeflow === "funding"
    && session.metadata?.fundingId === record._id.toHexString()
    && session.client_reference_id === record._id.toHexString()
    && session.amount_total === record.amountMinor && session.currency === record.currency
    && (!record.paymentReference || session.id === record.paymentReference);
}

const completed = "checkout.session.completed";
const succeeded = "checkout.session.async_payment_succeeded";
const failed = "checkout.session.async_payment_failed";
const expired = "checkout.session.expired";
const checkoutEvents = new Set([completed, succeeded, failed, expired]);

export async function reconcileStripeEvent(db, event, live = false) {
  if (event.livemode !== live) throw new ApiError(400, "Stripe event mode does not match.");
  if (!checkoutEvents.has(event.type)) return;

  const session = event.data?.object;
  if (session?.metadata?.lifeflow !== "funding") return;
  if (!objectIdSchema.safeParse(session.metadata.fundingId).success ||
      !Number.isSafeInteger(event.created) || event.created <= 0 || event.created > 4_000_000_000) {
    throw new ApiError(400, "Invalid Stripe Checkout event.");
  }

  const fundings = fundingCollection(db);
  const _id = new ObjectId(session.metadata.fundingId);
  const record = await fundings.findOne({ _id, paymentProvider: provider }, options);
  if (!record) throw new ApiError(503, "Checkout record is not available yet.");
  if ((record.liveMode === true) !== live || !matchesCheckout(session, record)) throw new ApiError(400, "Checkout details do not match.");

  const filter = {
    _id, paymentProvider: provider, amountMinor: session.amount_total, currency: session.currency,
    $or: [{ paymentReference: null }, { paymentReference: session.id }],
  };
  const updatedAt = new Date();
  const changes = { paymentReference: session.id, updatedAt };
  if (event.type === completed || event.type === succeeded) {
    if (session.status !== "complete" || session.payment_status !== "paid") return;
    filter.paymentStatus = { $in: ["pending", "expired", "failed"] };
    changes.paymentStatus = "paid";
    changes.paidAt = new Date(event.created * 1000);
  } else {
    if (session.payment_status !== "unpaid" || (event.type === expired && session.status !== "expired")
      || (event.type === failed && session.status !== "complete")) return;
    filter.paymentStatus = { $in: ["pending", "expired", "failed"] };
    filter.lastStripeEventAt = { $not: { $gte: event.created } };
    changes.paymentStatus = event.type === expired ? "expired" : "failed";
  }

  await fundings.updateOne(filter, {
    $set: changes, $max: { lastStripeEventAt: event.created },
  }, options);
}
