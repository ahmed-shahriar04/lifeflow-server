export function notFound(_req, res) {
  res.status(404).json({ message: "Route not found." });
}

export function handleError(error, _req, res, next) {
  if (res.headersSent) return next(error);

  const status = error.status;
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ message: "Request rejected." });
  }

  return res.status(500).json({ message: "Internal server error." });
}
