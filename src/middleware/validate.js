import ApiError from "../utils/ApiError.js";

export function validate(schemas) {
  return (req, res, next) => {
    const input = {};

    for (const [source, schema] of Object.entries(schemas)) {
      const result = schema.safeParse(req[source]);
      if (!result.success) return next(new ApiError(400, "Invalid request " + source + "."));
      input[source] = result.data;
    }

    res.locals.input = input;
    next();
  };
}
