import Stripe from "stripe";
import { z } from "zod";

export const currency = "usd";
export const provider = "stripe";
export const sessionIdSchema = z.string().max(255).regex(/^cs_test_[a-zA-Z0-9]+$/);
const boundsSchema = z.object({
  minMinor: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(50).max(1_000_000)),
  maxMinor: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(50).max(1_000_000)),
}).refine(({ minMinor, maxMinor }) => minMinor <= maxMinor);

export function stripeConfiguration(env = process.env) {
  const key = env.STRIPE_SECRET_KEY?.trim() ?? "";
  const secret = env.STRIPE_WEBHOOK_SECRET?.trim() ?? "";
  const amount = boundsSchema.safeParse({
    minMinor: env.STRIPE_MIN_AMOUNT_MINOR?.trim() || "100",
    maxMinor: env.STRIPE_MAX_AMOUNT_MINOR?.trim() || "100000",
  });
  const stripe = /^(?:sk|rk)_test_[a-zA-Z0-9]+$/.test(key)
    ? new Stripe(key, { timeout: 6500, maxNetworkRetries: 1 }) : null;
  const webhookSecret = /^whsec_[a-zA-Z0-9]+$/.test(secret) ? secret : null;
  return { stripe, webhookSecret, bounds: amount.success ? amount.data : null };
}

export const checkoutInput = z.strictObject({
  requestId: z.uuidv4(),
  amount: z.string().regex(/^\d{1,6}(?:\.\d{1,2})?$/).transform((value) => {
    const [whole, fractional = ""] = value.split(".");
    return Number(whole) * 100 + Number(fractional.padEnd(2, "0"));
  }),
});
