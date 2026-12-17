import assert from "node:assert/strict";
import { test } from "node:test";
import { readEnv } from "../src/config/env.js";
import { bloodGroups } from "../src/constants/bloodGroups.js";
import { defaultRole, roles } from "../src/constants/roles.js";
import { defaultDonationStatus, defaultUserStatus, donationStatuses, userStatuses } from "../src/constants/statuses.js";
import { districts, getDistrict, getUpazilas, isValidLocation } from "../src/modules/locations/locations.js";
import { getPagination, getPaginationMetadata, paginationSchema } from "../src/utils/pagination.js";
import { bloodGroupSchema, donationStatusSchema, objectIdSchema, roleSchema, userStatusSchema } from "../src/utils/validation.js";

test("environment defaults and CORS origin normalization", () => {
  assert.deepEqual(readEnv({}), {
    port: 5000, clientOrigins: ["http://localhost:3000"], mongoUri: "", databaseName: "lifeflow",
    authOrigin: "http://localhost:3000",
  });
  assert.deepEqual(readEnv({ CLIENT_URL: "https://example.com/, http://localhost:3000" }).clientOrigins,
    ["https://example.com", "http://localhost:3000"]);
});

test("invalid environment values and TLS bypass options are rejected without exposing input", () => {
  for (const [field, value] of [
    ["PORT", "0"], ["PORT", "65536"], ["PORT", "1e3"], ["NODE_ENV", "preview"],
    ["CLIENT_URL", "*"], ["CLIENT_URL", "https://example.com/path"],
    ["CLIENT_URL", "https://example.com?x=y"], ["BETTER_AUTH_URL", "ftp://example.com"],
    ["MONGODB_DB_NAME", "invalid/name"], ["MONGODB_URI", "https://example.com"],
    ["MONGODB_URI", "mongodb://localhost/?%74lsInsecure=true"],
    ["MONGODB_URI", "mongodb://localhost/?tlsAllowInvalidHostnames=true"],
    ["MONGODB_URI", "mongodb://localhost/?tlsAllowInvalidCertificates=true"],
  ]) assert.throws(() => readEnv({ [field]: value }), { message: "Invalid configuration: " + field });
  assert.throws(() => readEnv({ NODE_ENV: "production" }), /MONGODB_URI/);
});

test("roles and statuses match the assignment", () => {
  assert.deepEqual(roles, ["donor", "volunteer", "admin"]);
  assert.deepEqual(userStatuses, ["active", "blocked"]);
  assert.deepEqual(donationStatuses, ["pending", "inprogress", "done", "canceled"]);
  assert.deepEqual([defaultRole, defaultUserStatus, defaultDonationStatus], ["donor", "active", "pending"]);
  assert.equal(roleSchema.safeParse("owner").success, false);
  assert.equal(userStatusSchema.safeParse("pending").success, false);
  assert.equal(donationStatusSchema.safeParse("in-progress").success, false);
});

test("blood group validation allows only the eight assignment values", () => {
  assert.deepEqual(bloodGroups, ["A+", "A-", "B+", "B-", "AB+", "AB-", "O+", "O-"]);
  for (const group of bloodGroups) assert.equal(bloodGroupSchema.parse(group), group);
  for (const value of ["a+", "AB", ["O+"], { $ne: "O+" }]) {
    assert.equal(bloodGroupSchema.safeParse(value).success, false);
  }
});

test("pagination defaults, offsets and metadata", () => {
  assert.deepEqual(paginationSchema.parse({}), { page: 1, limit: 10 });
  const input = paginationSchema.parse({ page: "3", limit: "50" });
  assert.deepEqual(getPagination(input), { skip: 100, limit: 50 });
  assert.deepEqual(getPaginationMetadata(input, 101), { page: 3, limit: 50, total: 101, totalPages: 3 });
});

test("pagination rejects invalid input, excessive values and unknown keys", () => {
  for (const value of [
    { page: "0" }, { page: "-1" }, { page: "2.5" }, { page: "1e3" }, { page: 10001 },
    { limit: "51" }, { limit: ["10"] }, { limit: { $gt: 10 } }, { sort: "anything" },
  ]) assert.equal(paginationSchema.safeParse(value).success, false);
});

test("application document IDs reject malformed input and operators", () => {
  assert.equal(objectIdSchema.safeParse("0123456789abcdef01234567").success, true);
  for (const value of ["", "abcdefghijkl", "z123456789abcdef01234567", { $ne: "" }, null]) {
    assert.equal(objectIdSchema.safeParse(value).success, false);
  }
});

test("district and upazila IDs are unique and all upazilas have a known district", () => {
  assert.equal(districts.length, 64);
  assert.equal(new Set(districts.map(({ id }) => id)).size, 64);
  const allUpazilas = districts.flatMap(({ id }) => getUpazilas(id));
  assert.equal(allUpazilas.length, 495);
  assert.equal(new Set(allUpazilas.map(({ id }) => id)).size, 495);
  assert.ok(allUpazilas.every(({ id, name, districtId }) => /^\d+$/.test(id) && name.trim() && getDistrict(districtId)));
  const dhaka = districts.find(({ name }) => name === "Dhaka");
  const savar = getUpazilas(dhaka.id).find(({ name }) => name === "Savar");
  assert.equal(isValidLocation(dhaka.id, savar.id), true);
  assert.equal(isValidLocation("1", savar.id), false);
  assert.equal(getDistrict("99999"), undefined);
});
