import { MongoClient } from "mongodb";
import { initializeIndexes } from "./indexes.js";

let client;
let database;
let connection;
let retryAfter = 0;
let readinessCheck;
let ready = false;
let checkedAt = 0;

export function connectDatabase({ mongoUri, databaseName }) {
  if (!mongoUri) return Promise.resolve(null);
  if (connection) return connection;
  if (Date.now() < retryAfter) return Promise.reject(new Error("Database initialization is temporarily unavailable."));

  connection = (async () => {
    client = new MongoClient(mongoUri, {
      connectTimeoutMS: 5_000,
      serverSelectionTimeoutMS: 5_000,
      maxPoolSize: 10,
    });
    await client.connect();
    const connectedDatabase = client.db(databaseName);
    await connectedDatabase.command({ ping: 1 }, { timeoutMS: 1_500 });
    await initializeIndexes(connectedDatabase);
    database = connectedDatabase;
    return database;
  })().catch(async (error) => {
    try {
      await client?.close();
    } finally {
      client = undefined;
      connection = undefined;
      retryAfter = Date.now() + 2_000;
    }
    throw error;
  });

  return connection;
}

export function isDemoDatabase(database) {
  return /^lifeflow_demo(?:_[a-z0-9]+)*$/.test(database.databaseName ?? "");
}

export function getDatabase() {
  if (!database) throw new Error("Database is unavailable.");
  return database;
}

export function isDatabaseReady() {
  if (!database) return Promise.resolve(false);
  if (readinessCheck) return readinessCheck;
  if (Date.now() - checkedAt < 2_000) return Promise.resolve(ready);

  readinessCheck = database.command({ ping: 1 }, { timeoutMS: 1_500 })
    .then(() => true, () => false)
    .then((result) => {
      ready = result;
      checkedAt = Date.now();
      readinessCheck = undefined;
      return result;
    });

  return readinessCheck;
}

export async function closeDatabase() {
  database = undefined;
  await client?.close();
  client = undefined;
  connection = undefined;
  retryAfter = 0;
  readinessCheck = undefined;
  checkedAt = 0;
}
