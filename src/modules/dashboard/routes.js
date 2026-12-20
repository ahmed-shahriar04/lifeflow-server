import { Router } from "express";
import { z } from "zod";
import { getDatabase } from "../../config/database.js";
import { collections } from "../../config/indexes.js";
import { donationStatuses } from "../../constants/statuses.js";
import { createAuthentication, requireActive, requireCompleteProfile, requireRoles } from "../../middleware/auth.js";
import { validate } from "../../middleware/validate.js";
import { fundingTotals } from "../funding/records.js";
import { trendWindow } from "./trends.js";

const query = z.strictObject({ period: z.enum(["day", "week", "month"]).default("day") });
const timezone = "Asia/Dhaka";
const options = { timeoutMS: 3000 };

export function createDashboardRouter(authOrigin, database = getDatabase) {
  const router = Router();
  router.get("/statistics", createAuthentication(authOrigin, database), requireActive,
    requireCompleteProfile, requireRoles("admin", "volunteer"), validate({ query }), async (_req, res) => {
      const { period } = res.locals.input.query;
      const { points, start, end } = trendWindow(period);
      const db = database();
      const requests = db.collection(collections.donationRequests);
      const [totalDonors, demoDonors, groups, trend, totals] = await Promise.all([
        db.collection("user").countDocuments({ role: "donor" }, options),
        db.collection("user").countDocuments({ role: "donor", demo: true }, options),
        requests.aggregate([{ $group: {
          _id: "$status", count: { $sum: 1 },
          demo: { $sum: { $cond: [{ $eq: ["$demo", true] }, 1, 0] } },
        } }], options).toArray(),
        requests.aggregate([
          { $match: { createdAt: { $gte: start, $lt: end } } },
          { $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", timezone, date: {
              $dateTrunc: { date: "$createdAt", unit: period, timezone, startOfWeek: "monday" },
            } } },
            count: { $sum: 1 },
          } },
        ], options).toArray(),
        fundingTotals(db).catch(() => null),
      ]);
      const counts = Object.fromEntries(donationStatuses.map((status) => [
        status, groups.find(({ _id }) => _id === status)?.count ?? 0,
      ]));
      const countsByDate = new Map(trend.map(({ _id, count }) => [_id, count]));
      res.set("Cache-Control", "no-store").json({
        totalDonors, totalRequests: Object.values(counts).reduce((sum, count) => sum + count, 0),
        counts, demoDonors, demoRequests: groups.reduce((sum, group) => sum + group.demo, 0),
        fundingAvailable: totals !== null, fundingTotals: totals ?? [],
        trend: points.map(({ key }) => ({ date: key, count: countsByDate.get(key) ?? 0 })),
      });
    });
  return router;
}
