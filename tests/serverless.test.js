import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { closeDatabase, connectDatabase, getDatabase } from "../src/config/database.js";

const testUri = process.env.LIFEFLOW_TEST_MONGODB_URI;

test("the native Express export awaits concurrent cold requests and reuses its initialized pool",
  { skip: !testUri }, async (t) => {
    const uri = new URL(testUri);
    assert.equal(uri.protocol, "mongodb:");
    assert.equal(uri.hostname, "127.0.0.1");
    assert.equal(uri.username + uri.password, "");
    const databaseName = "lifeflow_serverless_test_" + randomUUID().replaceAll("-", "");
    process.env.MONGODB_URI = testUri;
    process.env.MONGODB_DB_NAME = databaseName;
    process.env.CLIENT_URL = "http://localhost:3000";
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    const { default: app } = await import("../app.js");
    assert.throws(getDatabase, /unavailable/);
    const server = app.listen(0, "127.0.0.1");
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
      try { await getDatabase().dropDatabase(); } finally { await closeDatabase(); }
    });
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    const request = (path) => fetch(origin + "/api" + path);
    assert.equal((await request("/health")).status, 200);
    assert.equal((await request("/locations/districts")).status, 200);
    assert.throws(getDatabase, /unavailable/);

    const [ready, list] = await Promise.all([request("/health/ready"), request("/donation-requests")]);
    assert.equal(ready.status, 200);
    assert.equal(list.status, 200);
    assert.deepEqual((await list.json()).requests, []);
    const database = getDatabase();
    assert.equal(await connectDatabase({ mongoUri: testUri, databaseName }), database);
    assert.equal(getDatabase(), database);
    const indexes = await database.collection("fundings").indexes();
    assert(indexes.some(({ name, unique }) => name === "provider_reference" && unique));
  });
