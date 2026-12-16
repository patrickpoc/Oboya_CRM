import "server-only";

import type { CrmSupabaseClient } from "@/lib/supabase/server";
import { STAGE_COLUMNS, toStageFields } from "./rows";
import type { SetupStage } from "./stages";

/** `country`: the country this pipeline belongs to; null = shared by every country (the one a country uses until it gets its own). */
export type PipelineStages = { pipeline: { id: string; name: string; country: string | null }; stages: SetupStage[] };

/**
 * The default pipeline of a country (else the shared default) with its stages (sort order) and opportunity counts per stage.
 * `country` is the one on screen; without it, the shared default.
 */
export async function loadDefaultPipeline(
  supabase: CrmSupabaseClient,
  country?: string | null
): Promise<PipelineStages | { error: { code?: string; message?: string } | null }> {
  const { data: defaults, error } = await supabase
    .from("crm_pipelines")
    .select("id, name, country_code")
    .eq("is_default", true);
  const own = country ? defaults?.find((p) => p.country_code === country) : undefined;
  const found = own ?? defaults?.find((p) => !p.country_code) ?? defaults?.[0];
  if (error || !found) return { error: error ?? { code: "P0002", message: "No default pipeline" } };
  const pipeline = { id: found.id, name: found.name, country: (found.country_code as string | null) ?? null };

  const { data: rows, error: stagesError } = await supabase
    .from("crm_pipeline_stages")
    .select(STAGE_COLUMNS)
    .eq("pipeline_id", pipeline.id)
    .order("sort_order")
    .order("label");
  if (stagesError) return { error: stagesError };

  // crm_delete_stage counts every opportunity (deleted ones too); a super
  // admin sees all of them through RLS, so the counts match the RPC.
  const counts = await Promise.all(
    (rows ?? []).map((row) =>
      supabase
        .from("crm_opportunities")
        .select("id", { count: "exact", head: true })
        .eq("stage_id", row.id)
        .then(({ count }) => count ?? 0)
    )
  );

  return {
    pipeline,
    stages: (rows ?? []).map((row, i) => ({ ...toStageFields(row), opportunityCount: counts[i] })),
  };
}
