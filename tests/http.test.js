import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { z } from "zod";
import { createApp } from "../src/app.js";
import { readEnv } from "../src/config/env.js";
import { handleError } from "../src/middleware/errors.js";
import { validate } from "../src/middleware/validate.js";

async function withServer(app, checks) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await checks("http://127.0.0.1:" + server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const makeApp = () => createApp(readEnv({ NODE_ENV: "test" }));

test("liveness returns 200 and unconfigured database readiness returns 503", async () => {
  await withServer(makeApp(), async (url) => {
    const root = await fetch(url + "/");
    assert.equal(root.status, 200);
    assert.deepEqual(await root.json(), {
      service: "LifeFlow API", health: "/api/health", readiness: "/api/health/ready",
    });
    const live = await fetch(url + "/api/health");
    assert.equal(live.status, 200);
    assert.deepEqual(await live.json(), { status: "ok" });
    const ready = await fetch(url + "/api/health/ready");
    assert.equal(ready.status, 503);
    assert.equal(ready.headers.get("cache-control"), "no-store");
    assert.deepEqual(await ready.json(), { status: "unavailable" });
  });
});

test("location endpoints return source IDs and reject invalid or unknown districts", async () => {
  await withServer(makeApp(), async (url) => {
    const response = await fetch(url + "/api/locations/districts");
    assert.equal(response.status, 200);
    const districts = await response.json();
    assert.equal(districts.length, 64);
    const districtId = districts.find(({ name }) => name === "Dhaka").id;
    const upazilasUrl = url + "/api/locations/upazilas";
    const valid = await fetch(upazilasUrl + "?districtId=" + districtId);
    assert.equal(valid.status, 200);
    const upazilas = await valid.json();
    assert.ok(upazilas.some(({ name }) => name === "Savar"));
    assert.ok(upazilas.every((upazila) => upazila.districtId === districtId));
    for (const [query, status] of [
      ["", 400], ["?districtId=abc", 400], ["?districtId=99999", 404],
      ["?districtId=1&districtId=2", 400], ["?districtId%5B%24ne%5D=0", 400],
    ]) {
      const result = await fetch(upazilasUrl + query);
      assert.equal(result.status, status);
      await result.json();
    }
  });
});

test("validation parses body, route params and query and rejects unauthorized fields", async () => {
  const app = express();
  app.use(express.json());
  app.post("/:id", validate({
    body: z.strictObject({ name: z.string().trim().min(1) }),
    params: z.strictObject({ id: z.string().regex(/^\d+$/) }),
    query: z.strictObject({ page: z.string().regex(/^\d+$/).transform(Number) }),
  }), (_req, res) => res.json(res.locals.input));
  app.use(handleError);

  await withServer(app, async (url) => {
    async function post(path, body) {
      return fetch(url + path, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
    }
    const valid = await post("/1?page=2", { name: " Example " });
    assert.equal(valid.status, 200);
    assert.deepEqual(await valid.json(), { params: { id: "1" }, query: { page: 2 }, body: { name: "Example" } });
    for (const [path, body] of [
      ["/bad?page=2", { name: "Example" }], ["/1?page=bad", { name: "Example" }],
      ["/1?page=2", { name: "Example", role: "admin" }], ["/1?page=2", { name: { $ne: "" } }],
    ]) {
      const invalid = await post(path, body);
      assert.equal(invalid.status, 400);
      await invalid.json();
    }
  });
});

test("404, malformed JSON and oversized JSON return safe responses", async () => {
  await withServer(makeApp(), async (url) => {
    const missing = await fetch(url + "/missing");
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { message: "Route not found." });
    for (const [body, status, message] of [
      ['{"private_marker":', 400, "Malformed JSON body."],
      [JSON.stringify({ value: "a".repeat(105_000) }), 413, "Request body is too large."],
    ]) {
      const response = await fetch(url + "/api/health", {
        method: "POST", headers: { "content-type": "application/json" }, body,
      });
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { message });
    }
  });
});

test("CORS restricts allowed origins and Helmet headers remain enabled", async () => {
  await withServer(makeApp(), async (url) => {
    const allowed = await fetch(url + "/api/health", { headers: { Origin: "http://localhost:3000" } });
    assert.equal(allowed.headers.get("access-control-allow-origin"), "http://localhost:3000");
    assert.equal(allowed.headers.get("x-content-type-options"), "nosniff");
    assert.equal(allowed.headers.get("x-powered-by"), null);
    await allowed.json();
    const denied = await fetch(url + "/api/health", { headers: { Origin: "https://example.invalid" } });
    assert.equal(denied.headers.get("access-control-allow-origin"), null);
    await denied.json();
  });
});

test("the API rate limiter rejects the 101st request", async () => {
  await withServer(makeApp(), async (url) => {
    for (let request = 0; request < 100; request++) {
      const response = await fetch(url + "/api/health");
      assert.equal(response.status, 200);
      await response.json();
    }
    const limited = await fetch(url + "/api/health");
    assert.equal(limited.status, 429);
    assert.deepEqual(await limited.json(), { message: "Too many requests. Try again later." });
  });
});
