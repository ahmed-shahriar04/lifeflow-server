import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import sharp from "sharp";
import { createAuthentication, requireActive, requireCompleteProfile, requireRoles } from "../src/middleware/auth.js";
import { handleError } from "../src/middleware/errors.js";
import { createAvatarRouter, normalizeAvatar } from "../src/modules/avatars/routes.js";

async function serve(app, check) {
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await check("http://127.0.0.1:" + server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("JWT verification loads the current account and session and enforces role, status and profile", async () => {
  const goodKey = await generateKeyPair("EdDSA");
  const otherKey = await generateKeyPair("EdDSA");
  const publicKey = await exportJWK(goodKey.publicKey);
  let published = [{ ...publicKey, kid: "test-key", alg: "EdDSA" }];
  let jwksRequests = 0;
  const keys = express();
  keys.get("/api/auth/jwks", (_req, res) => {
    jwksRequests++;
    res.json({ keys: published });
  });

  await serve(keys, async (issuer) => {
    const userId = new ObjectId();
    const sessionId = new ObjectId();
    let role = "admin";
    let status = "active";
    let bloodGroup = "O+";
    let revoked = false;
    const database = () => ({
      collection(name) {
        return { async findOne(filter) {
          if (name === "session") {
            assert.equal(filter._id.toHexString(), sessionId.toHexString());
            assert.equal(filter.userId.toHexString(), userId.toHexString());
            return revoked ? null : { _id: sessionId };
          }
          assert.equal(filter._id.toHexString(), userId.toHexString());
          return { role, status, bloodGroup, district: "1", upazila: "1", image: "https://i.ibb.co/avatar.webp" };
        } };
      },
    });

    const api = express();
    const authenticate = createAuthentication(issuer, database);
    api.get("/private", authenticate, requireActive, requireCompleteProfile, requireRoles("admin"), (_req, res) => res.sendStatus(204));
    api.use(handleError);

    async function token({ privateKey = goodKey.privateKey, kid = "test-key",
      subject = userId.toHexString(), expectedIssuer = issuer, audience = "lifeflow-api",
      expiration = "5m", notBefore = "0s" } = {}) {
      return new SignJWT({ sid: sessionId.toHexString(), role: "admin" })
        .setProtectedHeader({ alg: "EdDSA", kid }).setSubject(subject)
        .setIssuer(expectedIssuer).setAudience(audience).setIssuedAt().setNotBefore(notBefore)
        .setExpirationTime(expiration).sign(privateKey);
    }

    await serve(api, async (url) => {
      async function statusFor(value) {
        const response = await fetch(url + "/private", {
          headers: value ? { Authorization: "Bearer " + value } : {},
        });
        await response.arrayBuffer();
        return response.status;
      }

      assert.equal(await statusFor(), 401);
      assert.equal(await statusFor("malformed"), 401);
      assert.equal(await statusFor(await token({ privateKey: otherKey.privateKey })), 401);
      assert.equal(await statusFor(await token({ expiration: "-1m" })), 401);
      assert.equal(await statusFor(await token({ notBefore: "1m" })), 401);
      assert.equal(await statusFor(await token({ expectedIssuer: "https://other.example" })), 401);
      assert.equal(await statusFor(await token({ audience: "other-api" })), 401);
      assert.equal(await statusFor(await token({ subject: "invalid" })), 401);
      const valid = await token();
      const [header, payload, signature] = valid.split(".");
      const changedSignature = (signature.startsWith("A") ? "B" : "A") + signature.slice(1);
      assert.equal(await statusFor([header, payload, changedSignature].join(".")), 401);
      assert.equal(await statusFor(valid), 204);
      assert.equal(jwksRequests, 1);

      role = "donor";
      assert.equal(await statusFor(valid), 403);
      role = "volunteer";
      assert.equal(await statusFor(valid), 403);
      role = "admin";
      status = "blocked";
      assert.equal(await statusFor(valid), 403);
      status = "active";
      bloodGroup = "";
      assert.equal(await statusFor(valid), 403);
      bloodGroup = "O+";
      revoked = true;
      assert.equal(await statusFor(valid), 401);
      revoked = false;

      const rotated = { ...await exportJWK(otherKey.publicKey), kid: "rotated", alg: "EdDSA" };
      published = [...published, rotated];
      const rotatedToken = await token({ privateKey: otherKey.privateKey, kid: "rotated" });
      assert.equal(await statusFor(rotatedToken), 401);
      await new Promise((resolve) => setTimeout(resolve, 5_050));
      assert.equal(await statusFor(rotatedToken), 204);
      assert.equal(await statusFor(valid), 204);
      assert.equal(jwksRequests, 2);
    });
  });
});

test("an unavailable JWKS returns a sanitized service error", async () => {
  const keys = express();
  keys.get("/api/auth/jwks", (_req, res) => res.status(502).send("Internal provider detail"));
  await serve(keys, async (issuer) => {
    const { privateKey } = await generateKeyPair("EdDSA");
    const token = await new SignJWT({ sid: new ObjectId().toHexString() })
      .setProtectedHeader({ alg: "EdDSA", kid: "test-key" })
      .setSubject(new ObjectId().toHexString()).setIssuer(issuer).setAudience("lifeflow-api")
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    const api = express();
    api.get("/private", createAuthentication(issuer), (_req, res) => res.sendStatus(204));
    api.use(handleError);
    await serve(api, async (url) => {
      const response = await fetch(url + "/private", { headers: { Authorization: "Bearer " + token } });
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { message: "Authentication is temporarily unavailable." });
    });
  });
});

test("avatar normalization validates decoded content and emits a bounded WebP", async () => {
  const source = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#d82626" } }).png().toBuffer();
  const normalized = await normalizeAvatar(source, "image/png");
  const metadata = await sharp(normalized).metadata();
  assert.equal(metadata.format, "webp");
  assert.equal(metadata.width, 512);
  for (const [buffer, type] of [
    [source, "image/jpeg"], [Buffer.from("<svg/>"), "image/png"], [source.subarray(0, 24), "image/png"],
    [source, "image/svg+xml"], [Buffer.alloc(2 * 1024 * 1024 + 1), "image/png"],
  ]) {
    await assert.rejects(normalizeAvatar(buffer, type), { status: 400 });
  }
});

test("anonymous avatar uploads require a trusted browser origin and are rate limited", async () => {
  const app = express();
  app.use("/avatar", createAvatarRouter(["http://localhost:3000"]));
  app.use(handleError);
  await serve(app, async (url) => {
    const send = (origin, type = "image/png") => fetch(url + "/avatar", {
      method: "POST", body: "not an image", headers: { Origin: origin, "Content-Type": type },
    });
    assert.equal((await send("https://untrusted.example")).status, 403);
    assert.equal((await send("http://localhost:3000", "image/svg+xml")).status, 415);
    for (let index = 0; index < 5; index++) {
      assert.equal((await send("http://localhost:3000")).status, 400);
    }
    assert.equal((await send("http://localhost:3000")).status, 429);
  });
});
