import { z } from "zod";
import { ATLAS_ERROR_CODES, atlasSearchResultSchema } from "@/lib/crm/capture/contract";

export { atlasCreateResponseSchema, atlasOptionsSchema, atlasSearchResponseSchema } from "@/lib/crm/capture/contract";

/** Atlas error body: `{"error":"code"}`; only allowlisted codes are ever relayed. */
export const atlasErrorBodySchema = z.object({
  error: z.string(),
  companies: z.array(atlasSearchResultSchema).optional(),
});

/** Atlas codes (any status) -> our allowlisted code; unknown codes become "unavailable". */
export function allowlistedCode(code: string | undefined): (typeof ATLAS_ERROR_CODES)[number] {
  return (ATLAS_ERROR_CODES as readonly string[]).includes(code ?? "")
    ? (code as (typeof ATLAS_ERROR_CODES)[number])
    : "unavailable";
}
