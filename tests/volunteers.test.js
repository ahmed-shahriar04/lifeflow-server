import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { MongoClient, ObjectId } from "mongodb";
import { initializeIndexes } from "../src/config/indexes.js";
import { handleError } from "../src/middleware/errors.js";
import { createUsersRouter } from "../src/modules/users/routes.js";
import { createVolunteerRouter } from "../src/modules/volunteers/routes.js";

const uri = process.env.LIFEFLOW_TEST_MONGODB_URI;
test("volunteer applications are private, reviewed atomically and synchronized with direct promotion", {
  skip: !uri || !new URL(uri).searchParams.has("replicaSet"), timeout: 25_000,
}, async () => {
  const url = new URL(uri);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.username + url.password, "");
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 4000 });
  const db = client.db("lifeflow_volunteer_test_" + randomUUID().replaceAll("-", ""));
  let server;

  try {
    await initializeIndexes(db);
    const keys = await generateKeyPair("EdDSA");
    const jwk = { ...await exportJWK(keys.publicKey), alg: "EdDSA", kid: "volunteer-test" };
    const app = express();
    app.use(express.json());
    app.get("/api/auth/jwks", (_req, res) => res.json({ keys: [jwk] }));
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    app.use("/applications", createVolunteerRouter(base, () => db));
    app.use("/users", createUsersRouter(base, () => db));
    app.use(handleError);

    const accounts = db.collection("user");
    const applications = db.collection("volunteerApplications");
    async function user(name, role = "donor") {
      const _id = new ObjectId();
      const sid = new ObjectId();
      await accounts.insertOne({ _id, name, role, status: "active", email: name + "@example.test",
        image: "https://i.ibb.co/fixture.webp", bloodGroup: "O+", district: "1", upazila: "1", updatedAt: new Date() });
      await db.collection("session").insertOne({ _id: sid, userId: _id, expiresAt: new Date(Date.now() + 120_000) });
      const token = await new SignJWT({ sid: sid.toHexString(), role })
        .setProtectedHeader({ alg: "EdDSA", kid: jwk.kid }).setSubject(_id.toHexString()).setIssuer(base)
        .setAudience("lifeflow-api").setIssuedAt().setExpirationTime("2m").sign(keys.privateKey);
      return { _id, token };
    }

    async function call(path, actor, method = "GET", body) {
      const headers = actor ? { Authorization: "Bearer " + actor.token } : {};
      if (body) headers["Content-Type"] = "application/json";
      const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
      return { status: response.status, data: await response.json().catch(() => null) };
    }
    const [admin, first, other, blocked, direct, futureAdmin] = await Promise.all([
      user("Reviewer", "admin"), user("Applicant"), user("Another Donor"), user("Blocked Candidate"),
      user("Direct Candidate"), user("Future Admin"),
    ]);
    const form = { motivation: "I want to help people find blood donors.", availability: "weekends", acceptedResponsibilities: true };
    const submit = (actor, body = form) => call("/applications", actor, "POST", body);
    const review = (id, action, actor = admin) => call("/applications/" + id + "/" + action, actor, "PATCH",
      action === "reject" ? { reason: "Please add some detail." } : {});
    const role = (actor, value) => call("/users/" + actor._id + "/role", admin, "PATCH", { role: value });

    assert.equal((await submit(null)).status, 401);
    assert.equal((await submit(first, { ...form, role: "admin" })).status, 400);
    assert.equal((await submit(first, { ...form, acceptedResponsibilities: false })).status, 400);
    const competing = await Promise.all([submit(first), submit(first)]);
    assert.deepEqual(competing.map(({ status }) => status).sort(), [201, 409]);
    const id = competing.find(({ status }) => status === 201).data.application.id;
    assert.equal((await call("/applications/" + id, other)).status, 404);
    assert.equal((await call("/applications", first)).status, 403);
    assert.equal((await call("/applications/mine", first)).data.applications[0].status, "pending");
    assert.equal((await review(id, "approve", first)).status, 403);
    const filtered = await call("/applications?search=Applicant&status=pending&limit=1", admin);
    assert.equal(filtered.data.pagination.total, 1);
    assert.equal(filtered.data.applications[0].applicant.name, "Applicant");

    const decisions = await Promise.all([review(id, "approve"), review(id, "reject")]);
    assert.deepEqual(decisions.map(({ status }) => status).sort(), [204, 409]);
    const stored = await applications.findOne({ _id: new ObjectId(id) });
    const account = await accounts.findOne({ _id: first._id });
    assert.equal(account.role, stored.status === "approved" ? "volunteer" : "donor");
    assert(stored.reviewedBy.equals(admin._id));
    assert.equal((await call("/applications/mine", first)).data.profile.role, account.role);

    const rejected = (await submit(other)).data.application.id;
    assert.equal((await review(rejected, "reject")).status, 204);
    assert.equal((await submit(other)).status, 429);
    await applications.updateOne({ _id: new ObjectId(rejected) }, { $set: { reviewedAt: new Date(Date.now() - 86_401_000) } });
    const reconsidered = (await submit(other)).data.application.id;
    assert.equal((await review(reconsidered, "approve")).status, 204);
    assert.equal((await submit(other)).status, 403);
    assert.equal((await call("/applications/mine", other)).data.applications.length, 2);
    assert.equal((await call("/applications", other)).status, 403);

    const blockedId = (await submit(blocked)).data.application.id;
    assert.equal((await call("/users/" + blocked._id + "/status", admin, "PATCH", { status: "blocked" })).status, 200);
    assert.equal((await review(blockedId, "approve")).status, 409);
    assert.equal((await call("/applications/mine", blocked)).status, 403);

    const directId = (await submit(direct)).data.application.id;
    assert.equal((await role(direct, "volunteer")).status, 200);
    let resolved = await applications.findOne({ _id: new ObjectId(directId) });
    assert.equal(resolved.status, "approved");
    assert.equal(resolved.reviewSource, "direct-promotion");
    assert.equal((await review(directId, "reject")).status, 409);

    const futureId = (await submit(futureAdmin)).data.application.id;
    assert.equal((await role(futureAdmin, "admin")).status, 200);
    resolved = await applications.findOne({ _id: new ObjectId(futureId) });
    assert.equal(resolved.status, "rejected");
    assert.equal((await review(futureId, "approve")).status, 409);
    assert.equal((await accounts.findOne({ _id: futureAdmin._id })).role, "admin");
    const totals = (await call("/applications/statistics", admin)).data;
    assert.equal(totals.total, 6);
    assert.equal(totals.pending, 1);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.dropDatabase();
    await client.close();
  }
});
