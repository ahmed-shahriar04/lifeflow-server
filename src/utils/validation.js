import { z } from "zod";
import { bloodGroups } from "../constants/bloodGroups.js";
import { roles } from "../constants/roles.js";
import { donationStatuses, userStatuses } from "../constants/statuses.js";

export const bloodGroupSchema = z.enum(bloodGroups);
export const roleSchema = z.enum(roles);
export const userStatusSchema = z.enum(userStatuses);
export const donationStatusSchema = z.enum(donationStatuses);

// For application-owned MongoDB documents only.
export const objectIdSchema = z.string().regex(/^[0-9a-f]{24}$/i, "Invalid document ID.");
