import { Router } from "express";
import { isDatabaseReady } from "../config/database.js";

const healthRouter = Router();

healthRouter.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

healthRouter.get("/health/ready", async (_req, res) => {
  const ready = await isDatabaseReady();
  res.set("Cache-Control", "no-store");
  res.status(ready ? 200 : 503).json({ status: ready ? "ready" : "unavailable" });
});

export default healthRouter;
