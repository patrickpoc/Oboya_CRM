import { parseCreateEntity } from "@/lib/crm/atlas/schema";
import { createEntity, listEntities } from "@/lib/crm/atlas/service";
import { atlasRoute, json, parseJson } from "../_shared";

/**
 * GET  /api/inbound/atlas/entities: the active group companies an Atlas can send a company to.
 * POST /api/inbound/atlas/entities: creates a group company (name, optional legal name and tax id, currency), tied to the signing country.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return atlasRoute(request, "GET", async ({ db, country }) => json({ entities: await listEntities(db, country) }, 200));
}

export async function POST(request: Request) {
  return atlasRoute(request, "POST", async ({ db, country, body }) => {
    const input = parseJson(body);
    if (!input.ok) return json({ error: "Invalid JSON" }, 400);
    const parsed = parseCreateEntity(input.data);
    if (!parsed.ok) return json({ error: "Invalid payload", issues: parsed.issues }, 400);
    const r = await createEntity(db, country, parsed.data);
    return json(r.body, r.status);
  });
}
