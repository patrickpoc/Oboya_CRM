import { apiFetch } from "@/components/crm/common/api";
import type { CampaignProduct } from "@/lib/crm/campaigns/products";
import type {
  AudiencePreview,
  CampaignCreateInput,
  CampaignRecipientRow,
  CampaignRow,
  CampaignTemplateInput,
  CampaignTemplateRow,
  CampaignUpdateInput,
  RecipientStatus,
  ScheduleResult,
  SuppressionRow,
} from "@/lib/crm/campaigns/contract";

/** Single place that knows the /api/crm/campaigns URLs and response envelopes. */
const BASE = "/api/crm/campaigns";
const json = (body: unknown) => JSON.stringify(body);

export type CampaignDetail = { campaign: CampaignRow; templates: CampaignTemplateRow[] };

export async function createCampaign(input: Partial<CampaignCreateInput> & { name: string }) {
  return (await apiFetch<{ campaign: CampaignRow }>(BASE, { method: "POST", body: json(input) })).campaign;
}
export async function updateCampaign(id: string, input: CampaignUpdateInput) {
  return (await apiFetch<{ campaign: CampaignRow }>(`${BASE}/${id}`, { method: "PATCH", body: json(input) })).campaign;
}
export async function deleteCampaign(id: string) {
  await apiFetch(`${BASE}/${id}`, { method: "DELETE" });
}
export async function fetchCampaign(id: string, quiet = false): Promise<CampaignDetail> {
  return apiFetch<CampaignDetail>(`${BASE}/${id}`, { quiet });
}
export async function saveTemplate(id: string, input: CampaignTemplateInput) {
  await apiFetch(`${BASE}/${id}/templates`, { method: "PUT", body: json(input) });
}
export async function previewAudience(segment: unknown, signal?: AbortSignal) {
  const body = await apiFetch<{ preview: AudiencePreview }>(`${BASE}/audience/preview`, {
    method: "POST",
    body: json({ segment }),
    quiet: true,
    signal,
  });
  return body.preview;
}
export async function sendTest(id: string, recipients: string[], locale: string) {
  await apiFetch(`${BASE}/${id}/test`, { method: "POST", body: json({ recipients, locale }) });
}
export async function scheduleCampaign(id: string, scheduledAt?: string) {
  return apiFetch<{ result: ScheduleResult }>(`${BASE}/${id}/schedule`, {
    method: "POST",
    body: json(scheduledAt ? { scheduledAt } : {}),
  });
}
export async function cancelCampaign(id: string) {
  await apiFetch(`${BASE}/${id}/schedule`, { method: "DELETE" });
}
export async function processNow(id: string) {
  await apiFetch(`${BASE}/${id}/dispatch`, { method: "POST", body: "{}", quiet: true });
}
export async function fetchRecipients(id: string, q: { status?: RecipientStatus; page: number; pageSize: number }) {
  const sp = new URLSearchParams({ page: String(q.page), pageSize: String(q.pageSize) });
  if (q.status) sp.set("status", q.status);
  const body = await apiFetch<{ recipients: CampaignRecipientRow[]; total: number }>(`${BASE}/${id}/recipients?${sp}`, {
    quiet: true,
  });
  return { items: body.recipients, total: body.total };
}
export const recipientsCsvUrl = (id: string) => `${BASE}/${id}/recipients?format=csv`;

export async function fetchSuppressions() {
  return (await apiFetch<{ suppressions: SuppressionRow[] }>(`${BASE}/suppressions`)).suppressions;
}
export async function addSuppression(email: string) {
  await apiFetch(`${BASE}/suppressions`, { method: "POST", body: json({ email }) });
}
export async function removeSuppression(email: string) {
  await apiFetch(`${BASE}/suppressions/${encodeURIComponent(email)}`, { method: "DELETE" });
}

export async function searchProducts(q: string, signal?: AbortSignal) {
  const body = await apiFetch<{ products: CampaignProduct[] }>(`${BASE}/products?q=${encodeURIComponent(q)}`, {
    quiet: true,
    signal,
  });
  return body.products;
}
export async function productsByIds(ids: string[]) {
  if (ids.length === 0) return [];
  const body = await apiFetch<{ products: CampaignProduct[] }>(
    `${BASE}/products?ids=${ids.map(encodeURIComponent).join(",")}`,
    { quiet: true }
  );
  return body.products;
}
