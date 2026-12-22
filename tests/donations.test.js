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
import { createUsersRouter } from "../src/modules/users/routes.js";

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

test("MongoDB donation workflow, donor overview and profile authorization",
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
      app.use("/api/users", createUsersRouter(origin, () => db));
      app.use(handleError);

      async function account(name, role = "donor", status = "active", complete = true) {
        const _id = new ObjectId();
        const sessionId = new ObjectId();
        await db.collection("user").insertOne({
          _id, name, email: name + "@example.test", role, status, updatedAt: new Date(),
          image: complete ? "https://i.ibb.co/test.webp" : null, district: "1", upazila: "1", bloodGroup: "O+",
        });
        await db.collection("session").insertOne({ _id: sessionId, userId: _id, expiresAt: new Date(Date.now() + 60000) });
        const token = await new SignJWT({ sid: sessionId.toHexString() })
          .setProtectedHeader({ alg: "EdDSA", kid: "fixture" }).setSubject(_id.toHexString())
          .setIssuer(origin).setAudience("lifeflow-api").setIssuedAt().setExpirationTime("5m").sign(keys.privateKey);
        return { _id, token, email: name + "@example.test" };
      }

      const [owner, donor, other, admin, volunteer, blocked, incomplete, blockedVolunteer, blockedAdmin] = await Promise.all([
        account("owner"), account("donor"), account("other"), account("admin", "admin"),
        account("volunteer", "volunteer"), account("blocked", "donor", "blocked"),
        account("incomplete", "donor", "active", false),
        account("blocked-volunteer", "volunteer", "blocked"), account("blocked-admin", "admin", "blocked"),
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
      const volunteerRequest = await create(volunteer);
      assert.equal(volunteerRequest.status, 201);
      const volunteerRecord = await db.collection("donationRequests").findOne({ _id: new ObjectId(volunteerRequest.data.id) });
      assert.equal(volunteerRecord.requesterId.toHexString(), volunteer._id.toHexString());
      assert.equal(volunteerRecord.status, "pending");
      assert.equal((await send(path + "/confirm", { user: volunteer, method: "POST", body: {} })).status, 409);
      assert.equal((await send("/" + volunteerRequest.data.id, { user: admin, method: "DELETE" })).status, 204);
      for (const user of [blocked, blockedVolunteer, blockedAdmin]) {
        assert.equal((await send("/manage", { user })).status, 403);
        assert.equal((await send(path, { user })).status, 403);
        assert.equal((await send(path + "/status", { user, method: "PATCH", body: { status: "done" } })).status, 403);
        const response = await fetch(origin + "/api/users", { headers: { Authorization: "Bearer " + user.token } });
        assert.equal(response.status, 403);
        assert.deepEqual(await response.json(), { message: "This account cannot access LifeFlow." });
      }
      assert.equal((await create(owner, { ...sample, status: "done" })).status, 400);
      assert.equal((await create(owner, { ...sample, recipientDistrict: "2" })).status, 400);
      assert.equal((await send("/not-an-id", { user: owner })).status, 400);

      const demo = await db.collection("donationRequests").insertOne({ ...stored, _id: new ObjectId(), demo: true });
      const feed = await send();
      assert.equal(feed.data.pagination.total, 1);
      assert.equal(feed.data.requests[0].id, created.data.id);
      const evaluation = await send("?view=evaluation");
      assert.equal(evaluation.data.pagination.total, 1);
      assert.equal(evaluation.data.requests[0].id, demo.insertedId.toHexString());
      assert.equal(evaluation.data.requests[0].demo, true);
      await db.collection("donationRequests").deleteOne({ _id: demo.insertedId });
      assert.deepEqual(Object.keys(feed.data.requests[0]).sort(), [
        "bloodGroup", "district", "donationDate", "donationTime", "id", "recipientName", "status", "upazila",
      ]);
      const date = new Date(sample.donationDate + "T00:00:00Z");
      await db.collection("donationRequests").updateOne({ _id: stored._id }, { $set: { donationDate: date } });
      const imported = (await send("?date=" + sample.donationDate)).data;
      assert.equal(imported.pagination.total, 1);
      assert.equal(imported.requests[0].donationDate, sample.donationDate);
      const details = (await send(path, { user: donor })).data;
      assert.equal(details.donationDate, sample.donationDate);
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
      assert.deepEqual((await send("/assigned?status=inprogress", { user: winner })).data.requests.map(({ id }) => id), [stored._id.toHexString()]);
      assert.equal((await send("/assigned", { user: loser })).data.requests.length, 0);
      assert.equal((await send("/assigned", { user: volunteer })).status, 403);
      assert.equal((await send("/manage", { user: donor })).status, 403);
      const managed = (await send("/manage?status=inprogress", { user: volunteer })).data.requests[0];
      assert.equal(managed.actions.changeStatus, true);
      assert.equal(managed.actions.edit, false);
      assert.equal(managed.actions.remove, false);

      const status = (user, value) => send(path + "/status", { user, method: "PATCH", body: { status: value } });
      assert.equal((await status(winner, "done")).status, 403);
      assert.equal((await status(owner, "pending")).status, 400);
      assert.equal((await status(volunteer, "done")).status, 204);
      assert.equal((await send("/assigned?status=done", { user: winner })).data.requests[0].status, "done");
      assert.equal((await status(admin, "canceled")).status, 409);
      const extra = await create(owner);
      const extraPath = "/" + extra.data.id;
      assert.equal((await send(extraPath + "/status", { user: admin, method: "PATCH", body: { status: "canceled" } })).status, 409);
      assert.equal((await send(extraPath + "/confirm", { user: other, method: "POST" })).status, 204);
      assert.equal((await send(extraPath + "/status", { user: owner, method: "PATCH", body: { status: "canceled" } })).status, 204);
      assert.equal((await send("/mine?status=canceled&limit=1&page=1", { user: owner })).data.requests[0].status, "canceled");
      assert.equal((await send("/mine?limit=1&page=2", { user: owner })).data.pagination.totalPages, 2);
      const totals = await send("/mine/statistics", { user: owner });
      assert.equal(totals.status, 200);
      assert.deepEqual(totals.data.counts, { pending: 0, inprogress: 0, done: 1, canceled: 1 });
      assert.equal(totals.data.total, 2);
      assert.equal((await send("/mine/statistics", { user: volunteer })).status, 403);
      assert.equal((await send("/mine/statistics", { user: other })).data.total, 0);
      assert.equal((await send(extraPath, { user: admin, method: "DELETE" })).status, 204);
      assert.equal((await send(path, { user: owner, method: "DELETE" })).status, 204);
      assert.equal(await db.collection("donationRequests").countDocuments(), 0);
      for (const number of [1, 2, 3, 4]) {
        await create(owner, { ...sample, recipientName: "Recent " + number });
      }
      await create(other);
      const overview = await send("/mine/statistics", { user: owner });
      assert.equal(overview.data.total, 4);
      assert.deepEqual(overview.data.requests.map(({ recipientName }) => recipientName), ["Recent 4", "Recent 3", "Recent 2"]);

      const secondDistrict = { ...sample, recipientDistrict: "2", recipientUpazila: "18" };
      const filteredFixtures = [
        { ...sample, bloodGroup: "A+", recipientName: "Pending A+ in district one" },
        { ...secondDistrict, bloodGroup: "A+", recipientName: "Pending A+ in district two" },
        { ...sample, bloodGroup: "A+", recipientName: "Completed A+ in district one" },
      ];
      await db.collection("donationRequests").insertMany(filteredFixtures.map((record, index) => ({
        ...record, requesterId: owner._id, status: index === 2 ? "done" : "pending", createdAt: new Date(),
      })));
      const firstFilteredPage = await send("?bloodGroup=A%2B&limit=1");
      const secondFilteredPage = await send("?bloodGroup=A%2B&limit=1&page=2");
      assert.equal(firstFilteredPage.data.pagination.total, 2);
      assert.equal(secondFilteredPage.data.pagination.total, 2);
      assert.notEqual(firstFilteredPage.data.requests[0].id, secondFilteredPage.data.requests[0].id);
      const combined = await send("?bloodGroup=A%2B&districtId=1");
      assert.equal(combined.data.pagination.total, 1);
      assert.equal(combined.data.requests[0].recipientName, filteredFixtures[0].recipientName);
      assert.equal((await send("?districtId=2")).data.pagination.total, 1);
      for (const query of ["?districtId=999999", "?bloodGroup=unknown", "?status=done"]) {
        assert.equal((await send(query)).status, 400);
      }

      const editProfile = (user, body, path = "/me") => fetch(origin + "/api/users" + path, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...(user ? { Authorization: "Bearer " + user.token } : {}) },
        body: JSON.stringify(body),
      });
      const changes = { name: "Updated Donor", bloodGroup: "A+", district: "1", upazila: "1" };
      assert.equal((await editProfile(null, changes)).status, 401);
      assert.equal((await editProfile(blocked, changes)).status, 403);
      assert.equal((await editProfile(incomplete, changes)).status, 403);
      assert.equal((await editProfile(owner, changes, "/" + other._id)).status, 404);
      assert.equal((await editProfile(owner, { ...changes, email: "changed@example.test" })).status, 400);
      assert.equal((await editProfile(owner, { ...changes, role: "admin", status: "blocked", image: "https://i.ibb.co/unknown.webp" })).status, 400);
      assert.equal((await editProfile(owner, { ...changes, district: "2" })).status, 400);
      assert.equal((await editProfile(owner, { ...changes, avatar: { type: "image/png", data: "YWJjZA==" } })).status, 400);
      const original = await db.collection("user").findOne({ _id: owner._id });
      assert.equal(original.name, "owner");
      assert.equal(original.image, "https://i.ibb.co/test.webp");
      const saved = await editProfile(owner, changes);
      assert.equal(saved.status, 200);
      const profile = await saved.json();
      assert.equal(profile.name, changes.name);
      assert.equal(profile.email, owner.email);
      assert.equal(profile.role, "donor");
      assert.equal(profile.status, "active");
      assert.equal(profile.image, original.image);
      assert.equal((await db.collection("user").findOne({ _id: other._id })).name, "other");
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      try {
        await db.dropDatabase();
      } finally {
        await client.close();
      }
    }
  });
