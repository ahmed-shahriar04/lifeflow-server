import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { MongoClient, ObjectId } from "mongodb";
import { initializeIndexes } from "../src/config/indexes.js";
import { handleError } from "../src/middleware/errors.js";
import { createDonorRouter } from "../src/modules/donors/routes.js";
import { createUsersRouter } from "../src/modules/users/routes.js";

test("donor search rejects invalid relationships, raw plus signs, and query operators before database access", async () => {
  const app = express();
  app.use("/donors", createDonorRouter(() => { throw new Error("Unexpected database access"); }));
  app.use(handleError);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const base = "http://127.0.0.1:" + server.address().port + "/donors/search?";
    for (const invalid of [
      "bloodGroup=A+&districtId=1&upazilaId=1",
      "bloodGroup=A%2B&districtId=2&upazilaId=1",
      "bloodGroup=INVALID&districtId=1&upazilaId=1",
      "bloodGroup=A%2B&districtId[$ne]=1&upazilaId=1",
      "bloodGroup=A%2B&districtId=1&upazilaId=1&limit=51",
    ]) assert.equal((await fetch(base + invalid)).status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

const uri = process.env.LIFEFLOW_TEST_MONGODB_URI;
test("MongoDB donor search publishes exact, opted-in profiles only, with fresh updates and stable pagination",
  { skip: !uri, timeout: 25_000 }, async () => {
    const url = new URL(uri);
    assert.equal(url.protocol, "mongodb:");
    assert.equal(url.hostname, "127.0.0.1");
    assert.equal(url.username + url.password, "");
    const client = new MongoClient(uri, { serverSelectionTimeoutMS: 4000 });
    const db = client.db("lifeflow_search_test_" + randomUUID().replaceAll("-", ""));
    let server;
    try {
      await initializeIndexes(db);
      const key = await generateKeyPair("EdDSA");
      const jwk = { ...await exportJWK(key.publicKey), kid: "fixture", alg: "EdDSA" };
      const app = express();
      app.get("/api/auth/jwks", (_req, res) => res.json({ keys: [jwk] }));
      app.use("/donors", createDonorRouter(() => db));
      server = app.listen(0, "127.0.0.1");
      await once(server, "listening");
      const origin = "http://127.0.0.1:" + server.address().port;
      app.use("/users", createUsersRouter(origin, () => db));
      app.use(handleError);
      const users = db.collection("user");

      async function add(number, overrides = {}) {
        const row = {
          _id: new ObjectId(), role: "donor", status: "active", donorSearchVisible: true,
          name: "Same Name", image: "https://i.ibb.co/test-" + number + ".webp", bloodGroup: "A+",
          district: "1", upazila: "1", email: "private@example.test", phone: "private fixture",
          updatedAt: new Date(), ...overrides,
        };
        await users.insertOne(row);
        return row;
      }
      const first = await add(1, { image: "https://i.ibb.co/test-1.webp?private=fixture" });
      const second = await add(2);
      await add(3, { donorSearchVisible: false });
      await add(4, { status: "blocked" });
      await add(5, { role: "admin" });
      await add(6, { role: "volunteer" });
      await add(7, { image: null });
      await add(8, { bloodGroup: "A-" });
      await add(9, { upazila: "2" });
      await add(10, { district: "2", upazila: "7" });
      await add(11, { donorSearchVisible: [true] });
      await add(13, { demo: true });
      await add(14, { upazila: "99999" });
      const legacy = await add(12);
      await users.updateOne({ _id: legacy._id }, { $unset: { donorSearchVisible: "" } });

      async function search(filters = {}) {
        return fetch(origin + "/donors/search?" + new URLSearchParams({
          bloodGroup: "A+", districtId: "1", upazilaId: "1", limit: "1", ...filters,
        }));
      }
      const listing = await fetch(origin + "/donors/search?limit=2");
      const evaluation = await fetch(origin + "/donors/search?view=evaluation");
      assert.equal(evaluation.status, 200);
      const evaluatedDonors = await evaluation.json();
      assert.equal(evaluatedDonors.pagination.total, 1);
      assert.equal(evaluatedDonors.donors[0].demo, true);
      assert.equal(listing.status, 200);
      const all = await listing.json();
      assert.equal(all.pagination.total, 4);
      assert.equal(all.donors.length, 2);
      assert.deepEqual(Object.keys(all.donors[0]).sort(), ["bloodGroup", "district", "image", "name", "upazila"]);
      assert.equal((await fetch(origin + "/donors/search?bloodGroup=A%2B")).status, 400);
      const r1 = await search();
      const r2 = await search({ page: "2" });
      assert.equal(r1.headers.get("cache-control"), "no-store");
      const p1 = await r1.json();
      const p2 = await r2.json();
      assert.equal(p1.pagination.total, 2);
      assert.equal(p1.donors[0].image, "https://i.ibb.co/test-1.webp");
      assert.equal(p2.donors[0].image, second.image);
      assert.deepEqual(Object.keys(p1.donors[0]).sort(), ["bloodGroup", "district", "image", "name", "upazila"]);
      assert.equal((await (await search({ bloodGroup: "O-" })).json()).pagination.total, 0);
      assert.equal((await (await search({ upazilaId: "2" })).json()).donors[0].image, "https://i.ibb.co/test-9.webp");

      const sessionId = new ObjectId();
      await db.collection("session").insertOne({ _id: sessionId, userId: first._id, expiresAt: new Date(Date.now() + 60_000) });
      const token = await new SignJWT({ sid: sessionId.toHexString() }).setProtectedHeader({ alg: "EdDSA", kid: "fixture" })
        .setSubject(first._id.toHexString()).setIssuer(origin).setAudience("lifeflow-api").setIssuedAt().setExpirationTime("5m").sign(key.privateKey);
      async function profile(body) {
        return fetch(origin + "/users/me", {
          method: "PATCH", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ name: first.name, bloodGroup: "A+", district: "1", upazila: "1", ...body }),
        });
      }
      assert.equal((await profile({ donorSearchVisible: "true" })).status, 400);
      assert.equal((await profile({ donorSearchVisible: false })).status, 200);
      assert.equal((await (await search()).json()).donors[0].image, second.image);
      assert.equal((await profile({ donorSearchVisible: true, bloodGroup: "B+" })).status, 200);
      assert.equal((await (await search({ bloodGroup: "B+" })).json()).donors[0].image, "https://i.ibb.co/test-1.webp");
      let last;
      for (let i = 0; i < 22; i++) {
        last = await search();
        await last.arrayBuffer();
        if (last.status === 429) break;
      }
      assert.equal(last.status, 429);
    } finally {
      if (server) await new Promise((resolve) => server.close(resolve));
      try { await db.dropDatabase(); } finally { await client.close(); }
    }
  });
