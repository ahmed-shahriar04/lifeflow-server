import { z } from "zod";
import { bloodGroupSchema, donationStatusSchema, objectIdSchema } from "../../utils/validation.js";
import { paginationSchema } from "../../utils/pagination.js";
import { getDistrict, isValidLocation } from "../locations/locations.js";

const locationId = z.string().regex(/^[1-9]\d{0,5}$/);
const text = (min, max) => z.string().trim().min(min).max(max);

export const donationInput = z.strictObject({
  recipientName: text(2, 100),
  recipientDistrict: locationId,
  recipientUpazila: locationId,
  hospitalName: text(2, 120),
  fullAddress: text(3, 250),
  bloodGroup: bloodGroupSchema,
  donationDate: z.iso.date().regex(/^[1-9]/),
  donationTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  requestMessage: text(5, 2000),
}).refine((input) => isValidLocation(input.recipientDistrict, input.recipientUpazila), {
  path: ["recipientUpazila"], message: "Choose an upazila in the selected district.",
});

export const donationParams = z.strictObject({ id: objectIdSchema });
export const publicDonationFilters = paginationSchema.extend({
  view: z.literal("evaluation").optional(),
  bloodGroup: bloodGroupSchema.optional(),
  date: z.iso.date().optional(),
  districtId: locationId.refine((id) => Boolean(getDistrict(id))).optional(),
});
export const donationFilters = paginationSchema.extend({ status: donationStatusSchema.optional() });
export const statusChange = z.strictObject({ status: z.enum(["done", "canceled"]) });
