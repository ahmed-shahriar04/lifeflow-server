import express from "express";
import { createApp } from "./src/app.js";
import { connectDatabase } from "./src/config/database.js";
import { readEnv } from "./src/config/env.js";

const env = readEnv();
const app = createApp({
  ...env,
  app: express(),
  prepareDatabase: () => connectDatabase(env),
  // Vercel sets the client address at ingress. Local listeners keep the Express default.
  trustProxy: process.env.VERCEL === "1" ? 1 : false,
});

export default app;
