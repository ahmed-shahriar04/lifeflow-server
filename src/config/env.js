import "dotenv/config";

export const port = Number(process.env.PORT ?? 5000);
export const clientOrigins = (process.env.CLIENT_URL ?? "http://localhost:3000")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
