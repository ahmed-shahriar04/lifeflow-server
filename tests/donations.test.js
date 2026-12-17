import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { MongoClient, ObjectId } from "mongodb";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { handleError } from "../src/middleware/errors.js";
import { createDonationRouter } from "../src/modules/donations/routes.js";
import { donationInput } from "../src/modules/donations/validation.js";

const sample = {
  recipientName: "Fixture Recipient", recipientDistrict: "1", recipientUpazila: "1",
  hospitalName: "Fixture Hospital", fullAddress: "Fixture private hospital address", bloodGroup: "O+",
  donationDate: "2027-01-12", donationTime: "14:30", requestMessage: "Fixture private request message.",
};

test("donation validation rejects cross-district upazilas, invalid calendar values and protected fields", () => {
  assert.deepEqual(donationInput.parse(sample), sample);
  for (const bad of [
    { recipientDistrict: "2" }, { donationDate: "2027-02-29" }, { donationTime: "24:00" },
    { donorId: new ObjectId().toString() }, { requesterId: new ObjectId().toString() },
    { status: "done" }, { bloodGroup: { $ne: "" } },
  ]) assert.equal(donationInput.safeParse({ ...sample, ...bad }).success, false);
});

const testUri = process.env.LIFEFLOW_TEST_MONGODB_URI;

test("MongoDB donation workflow, concurrency, projections and account restrictions",
  { skip: !testUri, timeout: 20_000 }, async () => {
    const uri = new URL(testUri);
    assert.equal(uri.protocol, "mongodb:");
    assert.equal(uri.hostname, "127.0.0.1");
    assert.equal(uri.username + uri.password, "");
    const client = new MongoClient(testUri, { serverSelectionTimeoutMS: 3000 });
    const db = client.db("lifeflow_donation_test_" + randomUUID().replaceAll("-", ""));
    let server;
    try {
      const keys = await generateKeyPair("EdDSA");
      const jwk = { ...await exportJWK(keys.publicKey), alg: "EdDSA", kid: "fixture" };
      const app = express();
      app.use(express.json());
      app.get("/api/auth/jwks", (_req, res) => res.json({ keys: [jwk] }));
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      const origin = "http://127.0.0.1:" + server.address().port;
      app.use("/api/donation-requests", createDonationRouter(origin, () => db));
      app.use(handleError);

      async function account(name, role = "donor", status = "active", complete = true) {
        const _id = new ObjectId();
        const sessionId = new ObjectId();
        await db.collection("user").insertOne({
          _id, name, email: name + "@example.test", role, status,
          image: complete ? "https://i.ibb.co/test.webp" : null, district: "1", upazila: "1", bloodGroup: "O+",
        });
        await db.collection("session").insertOne({ _id: sessionId, userId: _id, expiresAt: new Date(Date.now() + 60000) });
        const token = await new SignJWT({ sid: sessionId.toHexString() })
          .setProtectedHeader({ alg: "EdDSA", kid: "fixture" }).setSubject(_id.toHexString())
          .setIssuer(origin).setAudience("lifeflow-api").setIssuedAt().setExpirationTime("5m").sign(keys.privateKey);
        return { _id, token, email: name + "@example.test" };
      }

      const [owner, donor, other, admin, volunteer, blocked, incomplete] = await Promise.all([
        account("owner"), account("donor"), account("other"), account("admin", "admin"),
        account("volunteer", "volunteer"), account("blocked", "donor", "blocked"),
        account("incomplete", "donor", "active", false),
      ]);

      async function send(path = "", { user, method = "GET", body, version } = {}) {
        const headers = {};
        if (user) headers.Authorization = "Bearer " + user.token;
        if (body !== undefined) headers["Content-Type"] = "application/json";
        if (version) headers["If-Match"] = JSON.stringify(version);
        const response = await fetch(origin + "/api/donation-requests" + path, {
          headers, method, body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, data: response.status === 204 ? null : await response.json() };
      }

      const create = (user, body = sample) => send("", { user, method: "POST", body });
      const created = await create(owner);
      assert.equal(created.status, 201);
      assert.equal(created.data.status, "pending");
      const path = "/" + created.data.id;
      const stored = await db.collection("donationRequests").findOne({ _id: new ObjectId(created.data.id) });
      assert.equal(stored.requesterId.toHexString(), owner._id.toHexString());
      assert.equal(stored.donorId, null);
      assert.equal(stored.donationDate, sample.donationDate);
      assert.equal(stored.donationTime, sample.donationTime);

      assert.equal((await send(path)).status, 401);
      assert.equal((await send("/mine")).status, 401);
      assert.equal((await create(blocked)).status, 403);
      assert.equal((await create(incomplete)).status, 403);
      assert.equal((await create(volunteer)).status, 403);
      assert.equal((await create(owner, { ...sample, status: "done" })).status, 400);
      assert.equal((await create(owner, { ...sample, recipientDistrict: "2" })).status, 400);
      assert.equal((await send("/not-an-id", { user: owner })).status, 400);

      const feed = await send();
      assert.deepEqual(Object.keys(feed.data.requests[0]).sort(), [
        "bloodGroup", "district", "donationDate", "donationTime", "id", "recipientName", "status", "upazila",
      ]);
      const details = (await send(path, { user: donor })).data;
      assert.equal(details.requester.email, owner.email);
      assert.equal(details.fullAddress, sample.fullAddress);
      assert.equal(details.requestMessage, sample.requestMessage);
      assert.equal((await send(path, { user: other, method: "PATCH", body: sample })).status, 403);
      assert.equal((await send(path, { user: other, method: "DELETE" })).status, 403);
      assert.equal((await send(path, { user: volunteer, method: "PATCH", body: sample })).status, 403);
      assert.equal((await send(path, { user: volunteer, method: "DELETE" })).status, 403);
      assert.equal((await send(path, { user: owner, method: "PATCH", body: { ...sample, requesterId: "bad" } })).status, 400);
      assert.equal((await send(path, { user: owner, method: "PATCH", body: sample, version: details.updatedAt })).status, 204);
      assert.equal((await send(path, { user: admin, method: "PATCH", body: sample, version: details.updatedAt })).status, 409);
      assert.equal((await send(path, { user: admin, method: "PATCH", body: sample })).status, 204);

      const confirm = (user) => send(path + "/confirm", { user, method: "POST" });
      assert.equal((await confirm(owner)).status, 403);
      assert.equal((await confirm(blocked)).status, 403);
      assert.equal((await confirm(incomplete)).status, 403);
      assert.equal((await send(path + "/confirm", { user: donor, method: "POST", body: { donorId: "bad" } })).status, 400);
      const attempts = await Promise.all([confirm(donor), confirm(other)]);
      assert.deepEqual(attempts.map(({ status }) => status).sort(), [204, 409]);
      const winner = attempts[0].status === 204 ? donor : other;
      const loser = winner === donor ? other : donor;
      const assigned = await db.collection("donationRequests").findOne({ _id: stored._id });
      assert.equal(assigned.donorId.toHexString(), winner._id.toHexString());
      assert.equal(assigned.status, "inprogress");
      assert.equal((await send()).data.requests.length, 0);
      assert.equal((await send(path, { user: loser })).status, 404);
      assert.equal((await send(path, { user: winner })).status, 200);
      assert.equal((await send(path, { user: volunteer })).status, 200);
      assert.equal((await send("/mine?status=inprogress", { user: owner })).data.requests[0].donor.email, winner.email);
      assert.equal((await send("/manage", { user: donor })).status, 403);
      const managed = (await send("/manage?status=inprogress", { user: volunteer })).data.requests[0];
      assert.equal(managed.actions.changeStatus, true);
      assert.equal(managed.actions.edit, false);
      assert.equal(managed.actions.remove, false);

      const status = (user, value) => send(path + "/status", { user, method: "PATCH", body: { status: value } });
      assert.equal((await status(winner, "done")).status, 403);
      assert.equal((await status(owner, "pending")).status, 400);
      assert.equal((await status(volunteer, "done")).status, 204);
      assert.equal((await status(admin, "canceled")).status, 409);
      const extra = await create(owner);
      const extraPath = "/" + extra.data.id;
      assert.equal((await send(extraPath + "/status", { user: admin, method: "PATCH", body: { status: "canceled" } })).status, 409);
      assert.equal((await send(extraPath + "/confirm", { user: other, method: "POST" })).status, 204);
      assert.equal((await send(extraPath + "/status", { user: owner, method: "PATCH", body: { status: "canceled" } })).status, 204);
      assert.equal((await send("/mine?status=canceled&limit=1&page=1", { user: owner })).data.requests[0].status, "canceled");
      assert.equal((await send("/mine?limit=1&page=2", { user: owner })).data.pagination.totalPages, 2);
      assert.equal((await send(extraPath, { user: admin, method: "DELETE" })).status, 204);
      assert.equal((await send(path, { user: owner, method: "DELETE" })).status, 204);
      assert.equal(await db.collection("donationRequests").countDocuments(), 0);
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      try {
        await db.dropDatabase();
      } finally {
        await client.close();
      }
    }
  });
