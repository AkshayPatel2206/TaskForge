import { z } from "zod";

export const createJobSchema = z.object({
  title: z.string().trim().min(1, "title is required").max(200),
  payload: z.unknown().optional(),
  priority: z.enum(["HIGH", "NORMAL", "LOW"]).default("NORMAL"),
  delaySeconds: z.number().int().min(0).max(604800).default(0),
});