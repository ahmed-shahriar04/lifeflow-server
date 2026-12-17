import { Router } from "express";
import { isDatabaseReady } from "../config/database.js";

export function createHealthRouter(prepareDatabase) {
  const router = Router();

  router.get("/health", (_req, res) => {
    res.set("Cache-Control", "no-store").json({ status: "ok" });
  });

  router.get("/health/ready", async (_req, res) => {
    let ready = false;
    try {
      await prepareDatabase?.();
      ready = await isDatabaseReady();
    } catch {
      // Keep readiness diagnostics generic.
    }
    res.set("Cache-Control", "no-store").status(ready ? 200 : 503)
      .json({ status: ready ? "ready" : "unavailable" });
  });
  return router;
}
