import { z } from "zod";

const uuid = z.string().uuid();
const note = z.string().trim().max(1000);

/** crm_account_pool_settings (single row). warn < release mirrors the SQL check. */
export const poolSettingsPatchSchema = z
  .object({
    enabled: z.boolean(),
    warn_after_months: z.number().int().min(1).max(35),
    release_after_months: z.number().int().min(2).max(36),
    lock_months: z.number().int().min(0).max(36),
    notify_manager_on_release: z.boolean(),
    active_since: z.string().datetime({ offset: true }).nullable(),
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "empty" })
  .refine(
    (v) => v.warn_after_months === undefined || v.release_after_months === undefined || v.warn_after_months < v.release_after_months,
    { path: ["warn_after_months"], message: "warn_before_release" }
  );

export const poolClaimSchema = z.object({}).strict();
export const poolAssignSchema = z.object({ userId: uuid }).strict();
export const poolRequestCreateSchema = z.object({ accountId: uuid, reason: z.string().trim().min(1).max(1000) }).strict();
export const poolDecideSchema = z.object({ decision: z.enum(["approve", "reject"]), note: note.optional() }).strict();
export const poolCancelSchema = z.object({}).strict();
export const poolRequestsQuerySchema = z.object({
  status: z.enum(["pending", "approved", "rejected", "cancelled", "expired"]).optional(),
});
