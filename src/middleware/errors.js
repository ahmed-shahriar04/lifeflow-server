import ApiError from "../utils/ApiError.js";

export function notFound(_req, _res, next) {
  next(new ApiError(404, "Route not found."));
}

export function handleError(error, _req, res, next) {
  if (res.headersSent) {
    // The response cannot be changed. Delegate with a sanitized error.
    return next(new Error("Response interrupted."));
  }

  if (error instanceof ApiError) {
    return res.status(error.status).json({ message: error.message });
  }

  if (error.type === "entity.parse.failed") {
    return res.status(400).json({ message: "Malformed JSON body." });
  }

  if (error.type === "entity.too.large") {
    return res.status(413).json({ message: "Request body is too large." });
  }

  const status = error.status;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ message: "Request rejected." });
  }

  return res.status(500).json({ message: "Internal server error." });
}
