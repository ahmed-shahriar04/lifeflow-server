import { createServer } from "node:http";
import { createApp } from "./app.js";
import { closeDatabase, connectDatabase } from "./config/database.js";
import { readEnv } from "./config/env.js";

let server;
let shuttingDown = false;

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  const timer = setTimeout(() => {
    console.error("Shutdown timed out.");
    server?.closeAllConnections();
    process.exit(1);
  }, 10_000);
  timer.unref();

  try {
    if (server?.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  } catch {
    exitCode = 1;
  }

  try {
    await closeDatabase();
  } catch {
    exitCode = 1;
  } finally {
    clearTimeout(timer);
    process.exit(exitCode);
  }
}

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

async function start() {
  let env;
  try {
    env = readEnv();
  } catch (error) {
    console.error(error.message);
    await shutdown(1);
    return;
  }

  try {
    await connectDatabase(env);
  } catch {
    if (!shuttingDown) console.error("Database initialization failed.");
    await shutdown(1);
    return;
  }

  if (shuttingDown) return;

  const localPreview = process.env.NODE_ENV !== "production" && process.env.LIFEFLOW_LOCAL_LIST_PREVIEW === "true";
  server = createServer(createApp({ ...env, includeFixtures: localPreview }));
  server.on("error", () => {
    console.error("HTTP server failed.");
    void shutdown(1);
  });
  server.listen(env.port, localPreview ? "127.0.0.1" : undefined, () => {
    console.log(env.mongoUri ? "API listening." : "API listening in database-unconfigured mode.");
  });
}

await start();
