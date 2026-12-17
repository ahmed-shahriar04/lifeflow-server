import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "node:test";

function childEnv(overrides) {
  return {
    ...process.env, PORT: "5000", NODE_ENV: "development", CLIENT_URL: "http://localhost:3000",
    MONGODB_URI: "", MONGODB_DB_NAME: "lifeflow_test", BETTER_AUTH_URL: "",
    ...overrides,
  };
}

test("production startup fails without a database URI", () => {
  const result = spawnSync(process.execPath, ["src/server.js"], {
    env: childEnv({ NODE_ENV: "production" }), encoding: "utf8", timeout: 5_000,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Invalid configuration: MONGODB_URI/);
});

test("unreachable configured MongoDB blocks startup with a generic diagnostic", async () => {
  const listener = createServer((socket) => socket.destroy()).listen(0, "127.0.0.1");
  await once(listener, "listening");
  try {
    const uri = "mongodb://127.0.0.1:" + listener.address().port;
    const child = spawn(process.execPath, ["src/server.js"], {
      env: childEnv({ NODE_ENV: "production", MONGODB_URI: uri }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const timer = setTimeout(() => child.kill(), 9_000);
    try {
      const [code] = await once(child, "close");
      assert.equal(code, 1);
      assert.equal(output.trim(), "Database initialization failed.");
    } finally {
      clearTimeout(timer);
    }
  } finally {
    await new Promise((resolve) => listener.close(resolve));
  }
});

test("unconfigured startup and graceful SIGTERM handler", { timeout: 8_000 }, async () => {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  // Windows terminates children directly on kill. Deliver the Node signal event through IPC there.
  const args = process.platform === "win32"
    ? ["--input-type=module", "-e", 'process.once("message", () => process.emit("SIGTERM")); await import("./src/server.js");']
    : ["src/server.js"];
  const child = spawn(process.execPath, args, {
    env: childEnv({ PORT: String(port) }), stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const closed = once(child, "exit");
  const timer = setTimeout(() => child.kill(), 7_000);

  try {
    const startup = await Promise.race([once(child.stdout, "data"), closed]);
    assert.match(String(startup[0]), /database-unconfigured/);
    const response = await fetch("http://127.0.0.1:" + port + "/api/health");
    assert.equal(response.status, 200);
    await response.json();
    if (process.platform === "win32") child.send("shutdown");
    else child.kill("SIGTERM");
    const [exitCode, signal] = await closed;
    assert.equal(exitCode, 0);
    assert.equal(signal, null);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});
