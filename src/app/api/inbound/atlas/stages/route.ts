import { listStages } from "@/lib/crm/atlas/service";
import { atlasRoute, json } from "../_shared";

/**
 * GET /api/inbound/atlas/stages: the pipelines of the signing country with their open stages, so the seller can choose where a company
 * enters (send takes `stageId`). A country with pipelines of its own gets only those; otherwise the shared ones.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return atlasRoute(request, "GET", async ({ db, country }) => json({ pipelines: await listStages(db, country) }, 200));
}