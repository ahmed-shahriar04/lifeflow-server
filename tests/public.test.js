import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { createPublicRouter } from "../src/modules/public/routes.js";
import { handleError } from "../src/middleware/errors.js";

const origin = "http://localhost:3000";

async function serve(database, checks) {
  const app = express();
  app.use(express.json());
  app.use("/api", createPublicRouter([origin], database));
  app.use(handleError);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await checks("http://127.0.0.1:" + server.address().port + "/api");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("statistics exposes only the donor count and supported districts and reuses a cached count", async () => {
  let reads = 0;
  const database = () => ({ collection(name) {
    return { async countDocuments(query, options) {
      assert.equal(options.timeoutMS, 1500);
      if (name === "user") {
        assert.deepEqual(query, { role: "donor", demo: { $ne: true } });
        reads++;
        return 2;
      }
      assert.equal(name, "donationRequests");
      assert.deepEqual(query.demo, { $ne: true });
      assert(["pending", "done"].includes(query.status));
      return query.status === "pending" ? 3 : 1;
    } };
  } });
  await serve(database, async (url) => {
    for (const response of await Promise.all([fetch(url + "/public/statistics"), fetch(url + "/public/statistics")])) {
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        registeredDonors: 2, supportedDistricts: 64, pendingRequests: 3, completedDonations: 1,
      });
    }
    assert.equal(reads, 1);
  });
});

test("statistics hides internal failures and does not invent counts", async () => {
  await serve(() => { throw new Error("Internal database detail"); }, async (url) => {
    const response = await fetch(url + "/public/statistics");
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { message: "Public statistics are temporarily unavailable." });
  });
});

test("contact validation, address restrictions, honeypot, safe insert, retries and rate limits", async () => {
  const saved = new Map();
  const database = () => ({ collection(name) {
    assert.equal(name, "contactMessages");
    return { async insertOne(record) {
      if (saved.has(record._id)) throw Object.assign(new Error(), { code: 11000 });
      saved.set(record._id, record);
    } };
  } });
  const message = { submissionId: randomUUID(), name: "Example Person", email: "person@example.test",
    subject: "General question", message: "This is an example contact message." };

  await serve(database, async (url) => {
    const send = (body, sender = origin) => fetch(url + "/contact", {
      method: "POST", headers: { Origin: sender, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal((await send(message, "https://unlisted.invalid")).status, 403);
    assert.equal((await send({ ...message, subject: { $ne: "" } })).status, 400);
    assert.equal((await send({ ...message, website: "spam" })).status, 204);
    assert.equal(saved.size, 0);
    assert.equal((await send(message)).status, 204);
    assert.equal((await send(message)).status, 204);
    assert.equal(saved.size, 1);
    const stored = saved.get(message.submissionId);
    assert.deepEqual(stored, {
      _id: message.submissionId, name: message.name, email: message.email,
      subject: message.subject, message: message.message, createdAt: stored.createdAt,
    });
    assert(stored.createdAt instanceof Date);
    assert.equal((await send({ ...message, submissionId: randomUUID() })).status, 429);
    assert.equal((await fetch(url + "/contact")).status, 404);
  });
});
