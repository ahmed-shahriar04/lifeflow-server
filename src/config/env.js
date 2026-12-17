import "dotenv/config";
import { z } from "zod";

function isHttpUrl(value) {
  const url = URL.parse(value);
  return Boolean(url && ["http:", "https:"].includes(url.protocol) &&
    !url.username && !url.password && !url.search && !url.hash);
}

const envSchema = z.object({
  PORT: z.string().regex(/^\d{1,5}$/).transform(Number).pipe(z.number().int().min(1).max(65535)),
  NODE_ENV: z.enum(["development", "test", "production"]),
  CLIENT_URL: z.array(z.string().refine((value) => {
    return isHttpUrl(value) && new URL(value).pathname === "/";
  })).min(1).transform((origins) => [...new Set(origins.map((value) => new URL(value).origin))]),
  MONGODB_URI: z.string().refine((value) => {
    if (!value) return true;
    if (!/^mongodb(?:\+srv)?:\/\/[^/?#]+/i.test(value)) return false;

    const params = new URLSearchParams(value.split("?")[1]);
    for (const [key, setting] of params) {
      if (["tlsinsecure", "tlsallowinvalidcertificates", "tlsallowinvalidhostnames"].includes(key.toLowerCase()) &&
          setting.toLowerCase() !== "false") return false;
    }
    return true;
  }),
  MONGODB_DB_NAME: z.string().regex(/^[A-Za-z0-9_-]{1,63}$/),
  BETTER_AUTH_URL: z.string().refine((value) => {
    if (!isHttpUrl(value)) return false;
    const url = new URL(value);
    return url.pathname === "/" && (url.protocol === "https:" ||
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
  }).transform((value) => new URL(value).origin),
}).superRefine((value, context) => {
  if (value.NODE_ENV === "production" && !value.MONGODB_URI) {
    context.addIssue({ code: "custom", path: ["MONGODB_URI"], message: "Required in production." });
  }
});

export function readEnv(source = process.env) {
  const result = envSchema.safeParse({
    PORT: source.PORT ?? "5000",
    NODE_ENV: source.NODE_ENV ?? "development",
    CLIENT_URL: (source.CLIENT_URL ?? "http://localhost:3000").split(",").map((url) => url.trim()),
    MONGODB_URI: (source.MONGODB_URI ?? "").trim(),
    MONGODB_DB_NAME: (source.MONGODB_DB_NAME ?? "lifeflow").trim(),
    BETTER_AUTH_URL: (source.BETTER_AUTH_URL || "http://localhost:3000").trim(),
  });

  if (!result.success) {
    const fields = [...new Set(result.error.issues.map(({ path }) => path[0]))];
    throw new Error("Invalid configuration: " + fields.join(", "));
  }

  const env = result.data;
  return {
    port: env.PORT,
    clientOrigins: env.CLIENT_URL,
    mongoUri: env.MONGODB_URI,
    databaseName: env.MONGODB_DB_NAME,
    authOrigin: env.BETTER_AUTH_URL,
  };
}
