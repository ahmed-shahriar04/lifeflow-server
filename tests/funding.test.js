import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { MongoClient, ObjectId } from "mongodb";
import Stripe from "stripe";
import { initializeIndexes } from "../src/config/indexes.js";
import { handleError } from "../src/middleware/errors.js";
import { createDashboardRouter } from "../src/modules/dashboard/routes.js";
import { createFundingRouter, createStripeWebhook } from "../src/modules/funding/routes.js";
import { matchesCheckout, reconcileStripeEvent, verifiedPayment } from "../src/modules/funding/records.js";
import { checkoutInput, stripeConfiguration } from "../src/modules/funding/stripe.js";

test("checkout input uses exact minor units and disallows currency or payment overrides", () => {
  const requestId = randomUUID();
  for (const [amount, minor] of [["5", 500], ["5.01", 501], ["0.1", 10]]) {
    assert.equal(checkoutInput.parse({ requestId, amount }).amount, minor);
  }
  for (const amount of ["-1", "1.005", "1e3", "5.", {}, 5]) {
    assert.equal(checkoutInput.safeParse({ requestId, amount }).success, false);
  }
  for (const fields of [{ currency: "eur" }, { paymentStatus: "paid" }, { userId: "other" }, { success_url: "https://example.test" }]) {
    assert.equal(checkoutInput.safeParse({ requestId, amount: "5", ...fields }).success, false);
  }
  assert.equal(stripeConfiguration({ STRIPE_SECRET_KEY: "sk_" + "live_fixture" }).stripe, null);
  assert.equal(stripeConfiguration({ STRIPE_MIN_AMOUNT_MINOR: "500", STRIPE_MAX_AMOUNT_MINOR: "100" }).bounds, null);
});

test("Stripe live mode requires explicit opt-in and separates payment records", async () => {
  const liveKey = "sk_" + "live_fixture";
  const testKey = "sk_" + "test_fixture";
  assert.equal(stripeConfiguration({ STRIPE_SECRET_KEY: liveKey }).stripe, null);
  assert.equal(stripeConfiguration({ STRIPE_MODE: "live", STRIPE_SECRET_KEY: testKey }).stripe, null);
  assert.ok(stripeConfiguration({ STRIPE_MODE: "live", STRIPE_SECRET_KEY: liveKey }).stripe);
  assert.equal(verifiedPayment(true).paymentReference.test("cs_test_fixture"), false);
  assert.equal(verifiedPayment(false).paymentReference.test("cs_live_fixture"), false);

  const _id = new ObjectId();
  const reference = _id.toHexString();
  const record = { _id, liveMode: true, amountMinor: 500, currency: "usd" };
  const session = {
    id: "cs_live_fixture", object: "checkout.session", livemode: true, mode: "payment",
    metadata: { lifeflow: "funding", fundingId: reference }, client_reference_id: reference,
    amount_total: 500, currency: "usd",
  };
  assert.equal(matchesCheckout(session, record), true);
  assert.equal(matchesCheckout({ ...session, id: "cs_test_fixture" }, record), false);
  assert.equal(matchesCheckout(session, { ...record, liveMode: undefined }), false);
  await assert.rejects(reconcileStripeEvent(null, { livemode: false }, true), /event mode does not match/);
});

const uri = process.env.LIFEFLOW_TEST_MONGODB_URI;
test("funding workflow uses MongoDB, SDK-signed test fixtures and mocked Stripe Checkout calls", {
  skip: !uri, timeout: 25_000,
}, async () => {
  const parsed = new URL(uri);
  assert.equal(parsed.protocol, "mongodb:");
  assert.equal(parsed.hostname, "127.0.0.1");
  assert.equal(parsed.username + parsed.password, "");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 4000 });
  const db = client.db("lifeflow_funding_test_" + randomUUID().replaceAll("-", ""));
  let server;
  try {
    await initializeIndexes(db);
    const keys = await generateKeyPair("EdDSA");
    const jwk = { ...await exportJWK(keys.publicKey), alg: "EdDSA", kid: "test-funding" };
    const stripeSDK = new Stripe("sk_" + "test_fixture");
    const webhookSecret = "whsec_" + randomUUID().replaceAll("-", "");
    const byKey = new Map();
    const byId = new Map();
    let failOnce = false;
    let origin;
    const stripe = {
      webhooks: stripeSDK.webhooks,
      checkout: { sessions: {
        async create(input, { idempotencyKey }) {
          assert.equal(input.mode, "payment");
          assert.deepEqual(input.allowed_payment_method_types, ["card"]);
          assert.equal("payment_method_types" in input, false);
          assert.equal(input.success_url, origin + "/funding/success?session_id={CHECKOUT_SESSION_ID}");
          assert.equal(input.cancel_url, origin + "/funding/cancel");
          assert.equal(input.client_reference_id, input.metadata.fundingId);
          if (!byKey.has(idempotencyKey)) {
            const id = "cs_test_" + randomUUID().replaceAll("-", "");
            const session = {
              id, object: "checkout.session", livemode: false, mode: input.mode, status: "open",
              payment_status: "unpaid", currency: input.line_items[0].price_data.currency,
              amount_total: input.line_items[0].price_data.unit_amount,
              client_reference_id: input.client_reference_id, metadata: input.metadata,
              url: "https://checkout.stripe.com/c/pay/" + id,
            };
            byKey.set(idempotencyKey, session);
            byId.set(id, session);
          }
          if (failOnce) {
            failOnce = false;
            throw new Error("Simulated provider timeout after session creation");
          }
          return byKey.get(idempotencyKey);
        },
        async retrieve(id) { return byId.get(id); },
      } },
    };
    const config = { stripe, webhookSecret, bounds: { minMinor: 100, maxMinor: 100000 } };
    const app = express();
    app.get("/api/auth/jwks", (_req, res) => res.json({ keys: [jwk] }));
    app.use("/api/webhooks", createStripeWebhook(() => db, config));
    app.use(express.json());
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    origin = "http://127.0.0.1:" + server.address().port;
    app.use("/api/fundings", createFundingRouter(origin, () => db, config));
    app.use("/api/dashboard", createDashboardRouter(origin, () => db));
    app.use(handleError);
    async function user(name, role = "donor", status = "active", complete = true) {
      const _id = new ObjectId(), sid = new ObjectId();
      await db.collection("user").insertOne({
        _id, name, email: name + "@example.test", role, status, image: complete ? "https://i.ibb.co/test.webp" : null,
        bloodGroup: "O+", district: "1", upazila: "1",
      });
      await db.collection("session").insertOne({ _id: sid, userId: _id, expiresAt: new Date(Date.now() + 120_000) });
      return new SignJWT({ sid: sid.toHexString() }).setProtectedHeader({ alg: "EdDSA", kid: "test-funding" })
        .setSubject(_id.toHexString()).setIssuer(origin).setAudience("lifeflow-api").setIssuedAt().setExpirationTime("5m")
        .sign(keys.privateKey);
    }

    const [owner, other, blocked, incomplete, admin, volunteer] = await Promise.all([
      user("Owner"), user("Other"), user("Blocked", "donor", "blocked"), user("Incomplete", "donor", "active", false),
      user("Admin", "admin"), user("Volunteer", "volunteer"),
    ]);
    async function call(path, token, body) {
      const headers = token ? { Authorization: "Bearer " + token } : {};
      if (body) headers["Content-Type"] = "application/json";
      const response = await fetch(origin + "/api" + path, { headers,
        method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined });
      return { status: response.status, data: await response.json() };
    }
    const checkout = (token, body) => call("/fundings/checkout", token, body);
    const creation = { requestId: randomUUID(), amount: "5.25" };
    assert.equal((await call("/fundings")).status, 401);
    assert.equal((await checkout(blocked, creation)).status, 403);
    assert.equal((await checkout(incomplete, creation)).status, 403);
    assert.equal((await checkout(other, { ...creation, amount: "0" })).status, 400);
    assert.equal((await checkout(other, { ...creation, amount: "1000.01" })).status, 400);
    assert.equal((await checkout(other, { ...creation, currency: "eur" })).status, 400);
    failOnce = true;
    assert.equal((await checkout(owner, { ...creation, live: true })).status, 409);
    assert.equal((await checkout(owner, creation)).status, 503);
    const retries = await Promise.all([checkout(owner, creation), checkout(owner, creation)]);
    assert.deepEqual(retries.map(({ status }) => status), [200, 200]);
    assert.equal(retries[0].data.url, retries[1].data.url);
    assert.equal(byKey.size, 1);
    assert.equal(await db.collection("fundings").countDocuments(), 1);
    const id = retries[0].data.url.split("/").at(-1);
    const session = byId.get(id);
    const checkStatus = (token, sessionId = id) => call("/fundings/checkout/" + sessionId, token);
    assert.equal((await checkStatus(other)).status, 404);
    assert.equal((await checkStatus(owner)).data.paymentStatus, "pending");
    const emptyHistory = (await call("/fundings", owner)).data;
    assert.deepEqual(emptyHistory.contributions, []);
    assert.deepEqual(emptyHistory.statistics, { currency: "usd", amountMinor: 0, contributions: 0, contributors: 0 });

    const now = Math.floor(Date.now() / 1000);
    function webhook(type, object, { invalid = false, live = false, created = now } = {}) {
      const payload = JSON.stringify({ type, livemode: live, data: { object }, created });
      const signature = invalid ? "invalid" : stripeSDK.webhooks.generateTestHeaderString({ payload, secret: webhookSecret });
      return fetch(origin + "/api/webhooks/stripe", {
        method: "POST", headers: { "Content-Type": "application/json", "Stripe-Signature": signature }, body: payload,
      });
    }
    const complete = { ...session, status: "complete" };
    const paid = { ...complete, payment_status: "paid" };
    assert.equal((await webhook("checkout.session.completed", paid, { invalid: true })).status, 400);
    assert.equal((await webhook("checkout.session.completed", paid, { live: true })).status, 400);
    assert.equal((await webhook("checkout.session.completed", { ...paid, amount_total: 526 })).status, 400);
    assert.equal((await webhook("checkout.session.completed", { ...paid, currency: "eur" })).status, 400);
    assert.equal((await webhook("checkout.session.completed", complete)).status, 200);
    assert.equal((await checkStatus(owner)).data.paymentStatus, "pending");
    const results = await Promise.all([
      webhook("checkout.session.completed", paid), webhook("checkout.session.completed", paid),
    ]);
    assert.deepEqual(results.map(({ status }) => status), [200, 200]);
    await webhook("checkout.session.expired", { ...session, status: "expired" }, { created: now - 1 });
    assert.equal((await checkStatus(owner)).data.paymentStatus, "paid");
    const history = (await call("/fundings", owner)).data.contributions;
    assert.equal(history.length, 1);
    assert.deepEqual(Object.keys(history[0]).sort(), ["amountMinor", "contributorName", "currency", "paidAt"]);
    assert.equal(history[0].amountMinor, 525);
    assert.equal(history[0].contributorName, "Owner");

    const second = await checkout(owner, { requestId: randomUUID(), amount: "10" });
    const expiredId = second.data.url.split("/").at(-1);
    const expiring = byId.get(expiredId);
    await webhook("checkout.session.expired", { ...expiring, status: "expired" }, { created: now + 1 });
    await webhook("checkout.session.async_payment_failed", { ...expiring, status: "complete" }, { created: now });
    assert.equal((await checkStatus(owner, expiredId)).data.paymentStatus, "expired");
    const third = await checkout(owner, { requestId: randomUUID(), amount: "11" });
    const failedId = third.data.url.split("/").at(-1);
    await webhook("checkout.session.async_payment_failed", { ...byId.get(failedId), status: "complete" });
    assert.equal((await checkStatus(owner, failedId)).data.paymentStatus, "failed");
    assert.equal((await call("/fundings", other)).data.pagination.total, 1);
    for (const staff of [admin, volunteer]) {
      const dashboard = await call("/dashboard/statistics", staff);
      assert.deepEqual(dashboard.data.fundingTotals, [{ currency: "usd", amountMinor: 525 }]);
    }
    const original = await db.collection("fundings").findOne({ paymentReference: id });
    const { _id: _fixtureId, checkoutKey: _checkoutKey, ...verified } = original;
    await db.collection("fundings").insertOne({
      ...verified, liveMode: true, paymentReference: "cs_live_fixture", amountMinor: 700,
    });
    assert.equal((await call("/fundings?mode=live", owner)).status, 403);
    for (const staff of [admin, volunteer]) {
      const liveHistory = await call("/fundings?mode=live", staff);
      assert.equal(liveHistory.status, 200);
      assert.equal(liveHistory.data.historyLive, true);
      assert.equal(liveHistory.data.statistics.amountMinor, 700);
      const testHistory = await call("/fundings?mode=test", staff);
      assert.equal(testHistory.data.historyLive, false);
      assert.equal(testHistory.data.statistics.amountMinor, 525);
    }
    await db.collection("fundings").insertOne({ ...verified, paymentReference: "cs_test_eurfixture", currency: "eur", amountMinor: 200 });
    const separated = await call("/dashboard/statistics", admin);
    assert.deepEqual(separated.data.fundingTotals, [{ currency: "eur", amountMinor: 200 }, { currency: "usd", amountMinor: 525 }]);
    const paginated = await call("/fundings?page=2&limit=1", owner);
    assert.equal(paginated.data.pagination.totalPages, 2);
    assert.equal(paginated.data.contributions.length, 1);
    assert.deepEqual(paginated.data.statistics, { currency: "usd", amountMinor: 525, contributions: 1, contributors: 1 });
    await db.collection("fundings").insertMany([
      { ...verified, paymentReference: "cs_test_sameuserfixture", amountMinor: 275 },
      { ...verified, paymentReference: "cs_test_otheruserfixture", userId: new ObjectId(), amountMinor: 100 },
    ]);
    const totals = (await call("/fundings?limit=1", owner)).data;
    assert.equal(totals.contributions.length, 1);
    assert.deepEqual(totals.statistics, { currency: "usd", amountMinor: 900, contributions: 3, contributors: 2 });
    assert.equal((await call("/dashboard/statistics", owner)).status, 403);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    try { await db.dropDatabase(); } finally { await client.close(); }
  }
});
