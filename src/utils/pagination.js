import { z } from "zod";

function positiveInteger(maximum) {
  return z.union([z.number(), z.string().regex(/^[1-9]\d*$/).transform(Number)])
    .pipe(z.number().int().min(1).max(maximum));
}

export const paginationSchema = z.strictObject({
  page: positiveInteger(10_000).default(1),
  limit: positiveInteger(50).default(10),
});

export function getPagination({ page, limit }) {
  return { skip: (page - 1) * limit, limit };
}

export function getPaginationMetadata({ page, limit }, total) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}
