import express, { Router } from "express";
import { rateLimit } from "express-rate-limit";
import sharp from "sharp";
import ApiError from "../../utils/ApiError.js";

export const imageTypes = new Map([
  ["image/jpeg", "jpeg"], ["image/png", "png"], ["image/webp", "webp"],
]);
export const sizeLimit = 2 * 1024 * 1024;

export async function normalizeAvatar(buffer, contentType) {
  const format = imageTypes.get(contentType);
  if (!format || !Buffer.isBuffer(buffer) || !buffer.length || buffer.length > sizeLimit) {
    throw new ApiError(400, "Upload a JPEG, PNG, or WebP image up to 2 MB.");
  }

  try {
    const image = sharp(buffer, { limitInputPixels: 16_000_000, failOn: "warning" });
    const metadata = await image.metadata();
    if (metadata.format !== format || (metadata.pages ?? 1) !== 1) throw new Error();
    return await image.rotate().resize({
      width: 512, height: 512, fit: "inside", withoutEnlargement: true,
    }).webp({ quality: 82 }).toBuffer();
  } catch {
    throw new ApiError(400, "The file is not a supported, readable image.");
  }
}

let uploads = 0;

export async function uploadAvatar(buffer, contentType) {
  if (uploads >= 4) throw new ApiError(503, "Avatar uploads are busy. Try again shortly.");
  uploads++;
  try {
    const image = await normalizeAvatar(buffer, contentType);
    if (!process.env.IMGBB_API_KEY?.trim()) throw new ApiError(503, "Avatar uploads are temporarily unavailable.");
    const form = new FormData();
    form.set("key", process.env.IMGBB_API_KEY.trim());
    form.set("image", new Blob([image], { type: "image/webp" }), "avatar.webp");

    let url;
    try {
      const result = await fetch("https://api.imgbb.com/1/upload", {
        method: "POST", body: form, redirect: "error", signal: AbortSignal.timeout(8_000),
      });
      if (result.ok) url = URL.parse((await result.json())?.data?.url);
    } catch {
      // The provider response and request credentials stay server-side.
    }

    if (!url || url.origin !== "https://i.ibb.co" || url.username || url.password) {
      throw new ApiError(503, "Avatar upload failed. Try again later.");
    }
    return url.href;
  } finally {
    uploads--;
  }
}

export function createAvatarRouter(clientOrigins) {
  const router = Router();
  const windowMs = 15 * 60 * 1000;
  const limits = { windowMs, standardHeaders: "draft-8", legacyHeaders: false,
    message: { message: "Too many avatar uploads. Try again later." } };


  router.post("/",
    (req, _res, next) => {
      if (!clientOrigins.includes(req.get("origin"))) throw new ApiError(403, "Upload origin is not allowed.");
      if (!req.is([...imageTypes.keys()])) throw new ApiError(415, "Upload a JPEG, PNG, or WebP image.");
      next();
    },
    rateLimit({ ...limits, limit: 5 }),
    rateLimit({ ...limits, limit: 40, keyGenerator: () => "avatar-uploads" }),
    express.raw({ type: [...imageTypes.keys()], limit: sizeLimit, inflate: false }),
    async (req, res) => {
      const image = await uploadAvatar(req.body, req.is([...imageTypes.keys()]));
      res.set("Cache-Control", "no-store").status(201).json({ image });
    },
  );

  return router;
}
