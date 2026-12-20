import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { MongoClient, ObjectId } from "mongodb";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { handleError } from "../src/middleware/errors.js";
import { createDashboardRouter } from "../src/modules/dashboard/routes.js";
import { createUsersRouter } from "../src/modules/users/routes.js";
import { trendWindow } from "../src/modules/dashboard/trends.js";

test("trend windows use Dhaka midnight, Mondays, and the first of the month", () => {
  const now = new Date("2026-12-31T18:00:00.000Z");
  const daily = trendWindow("day", now);
  assert.equal(daily.points.at(-1).key, "2027-01-01");
  assert.equal(daily.start.toISOString(), "2026-12-25T18:00:00.000Z");
  assert.equal(daily.end.toISOString(), "2027-01-01T18:00:00.000Z");
  assert.equal(trendWindow("week", now).points.at(-1).key, "2026-12-28");
  assert.equal(trendWindow("month", now).points[0].key, "2026-08-01");
});

const uri = process.env.LIFEFLOW_TEST_MONGODB_URI;
test("staff analytics, administrative transitions and concurrent lockout protection", {
  skip: !uri || !new URL(uri).searchParams.has("replicaSet"), timeout: 25_000,
}, async () => {
  const url = new URL(uri);
  assert.equal(url.protocol, "mongodb:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username + url.password, "");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 4000 });
  const db = client.db("lifeflow_staff_test_" + randomUUID().replaceAll("-", ""));
  let server;
  try {
    const key = await generateKeyPair("EdDSA");
    const jwk = { ...await exportJWK(key.publicKey), kid: "staff-fixture", alg: "EdDSA" };
    const app = express();
    app.get("/api/auth/jwks", (_req, res) => res.json({ keys: [jwk] }));
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    app.use("/api/users", createUsersRouter(origin, () => db));
    app.use("/api/dashboard", createDashboardRouter(origin, () => db));
    app.use(handleError);

    async function account(name, role) {
      const _id = new ObjectId(), sid = new ObjectId();
      await db.collection("user").insertOne({
        _id, name, email: name + "@example.test", role, status: "active",
        bloodGroup: "O+", district: "1", upazila: "1", image: "https://i.ibb.co/test.webp",
        createdAt: new Date(), updatedAt: new Date(), privateFixture: "must not escape",
      });
      await db.collection("session").insertOne({ _id: sid, userId: _id, expiresAt: new Date(Date.now() + 120_000) });
      const token = await new SignJWT({ sid: sid.toHexString(), role })
        .setProtectedHeader({ alg: "EdDSA", kid: "staff-fixture" }).setSubject(_id.toHexString())
        .setIssuer(origin).setAudience("lifeflow-api").setIssuedAt().setExpirationTime("5m").sign(key.privateKey);
      return { id: _id.toHexString(), token };
    }

    const [first, second, volunteer, donor, extra] = await Promise.all([
      account("first", "admin"), account("second", "admin"), account("volunteer", "volunteer"),
      account("donor", "donor"), account("extra", "donor"),
    ]);
    async function send(path, user, body) {
      const headers = user ? { Authorization: "Bearer " + user.token } : {};
      if (body) headers["Content-Type"] = "application/json";
      const response = await fetch(origin + "/api" + path, {
        headers, method: body ? "PATCH" : "GET", body: body ? JSON.stringify(body) : undefined,
      });
      return { status: response.status, cache: response.headers.get("cache-control"), data: await response.json() };
    }
    const role = (actor, target, next) => send("/users/" + target.id + "/role", actor, { role: next });
    const status = (actor, target, next) => send("/users/" + target.id + "/status", actor, { status: next });
    const stats = "/dashboard/statistics";
    const start = trendWindow("day").points.at(-1).instant.getTime();
    await db.collection("donationRequests").insertMany([
      { status: "pending", createdAt: new Date(start - 1) },
      { status: "done", createdAt: new Date(start) },
      { status: "inprogress", createdAt: new Date(start + 1000) },
      { status: "canceled", createdAt: new Date(start + 2000) },
    ]);
    for (const staff of [first, volunteer]) {
      const result = await send(stats, staff);
      assert.equal(result.status, 200);
      assert.equal(result.cache, "no-store");
      assert.equal(result.data.totalDonors, 2);
      assert.equal(result.data.totalRequests, 4);
      assert.equal(result.data.fundingAvailable, true);
      assert.deepEqual(result.data.fundingTotals, []);
      assert.deepEqual(result.data.counts, { pending: 1, inprogress: 1, done: 1, canceled: 1 });
      assert.deepEqual(result.data.trend.slice(-2).map(({ count }) => count), [1, 3]);
      for (const [period, length] of [["week", 8], ["month", 6]]) {
        const byPeriod = await send(stats + "?period=" + period, staff);
        assert.equal(byPeriod.status, 200);
        assert.equal(byPeriod.data.trend.length, length);
      }
    }
    assert.equal((await send(stats + "?period=year", first)).status, 400);
    assert.equal((await send(stats, donor)).status, 403);
    assert.equal((await send("/users")).status, 401);
    assert.equal((await send("/users", volunteer)).status, 403);
    assert.equal((await role(donor, donor, "admin")).status, 403);
    assert.equal((await status(volunteer, donor, "blocked")).status, 403);
    const page = await send("/users?limit=2&page=2", first);
    assert.equal(page.data.users.length, 2);
    assert.equal(page.data.pagination.total, 5);
    assert.deepEqual(Object.keys(page.data.users[0]).sort(), ["bloodGroup", "createdAt", "email", "id", "image", "isSelf", "name", "role", "status"]);

    assert.equal((await status(first, first, "blocked")).status, 403);
    const concurrent = await Promise.all([status(first, second, "blocked"), status(second, first, "blocked")]);
    assert.equal(concurrent.filter(({ status }) => status === 200).length, 1);
    assert.equal(await db.collection("user").countDocuments({ role: "admin", status: "active" }), 1);
    const [survivor, blocked] = concurrent[0].status === 200 ? [first, second] : [second, first];
    assert.equal((await status(survivor, survivor, "blocked")).status, 403);
    assert.equal((await role(blocked, donor, "admin")).status, 403);
    assert.equal((await send(stats, blocked)).status, 403);
    assert.equal((await send("/users?status=blocked", survivor)).data.users.length, 1);
    assert.equal((await status(survivor, blocked, "active")).status, 200);
    assert.equal((await send("/users?status=active", blocked)).data.users.length, 5);
    assert.equal((await status(survivor, blocked, "active")).status, 409);
    assert.equal((await status(survivor, donor, "blocked")).status, 200);
    assert.equal((await status(survivor, donor, "active")).status, 200);
    assert.equal((await role(survivor, donor, "volunteer")).status, 200);
    assert.equal((await send(stats, donor)).status, 200);
    assert.equal((await send("/users", donor)).status, 403);
    assert.equal((await role(survivor, donor, "admin")).status, 200);
    assert.equal((await send("/users", donor)).status, 200);
    assert.equal((await role(survivor, extra, "admin")).status, 200);
    assert.equal((await role(survivor, extra, "volunteer")).status, 409);
    assert.equal((await role(survivor, extra, "donor")).status, 400);
    assert.equal((await status(survivor, extra, "invalid")).status, 400);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    try { await db.dropDatabase(); } finally { await client.close(); }
  }
});
