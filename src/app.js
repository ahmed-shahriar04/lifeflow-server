import cors from "cors";
import express from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { clientOrigins } from "./config/env.js";
import { handleError, notFound } from "./middleware/errors.js";
import healthRouter from "./routes/health.js";

const app = express();

app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: clientOrigins }));
app.use("/api", rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 100,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { message: "Too many requests. Try again later." },
}));
app.use(express.json({ limit: "100kb" }));
app.use("/api", healthRouter);
app.use(notFound);
app.use(handleError);

export default app;
