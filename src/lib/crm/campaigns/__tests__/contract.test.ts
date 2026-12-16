import { describe, expect, it } from "vitest";
import {
  AudiencePreviewRequestSchema,
  CAMPAIGN_TOKEN_RE,
  CampaignCreateSchema,
  CampaignTemplateSchema,
  CampaignUpdateSchema,
  RecipientsQuerySchema,
  RecordResultSchema,
  ScheduleRequestSchema,
  SegmentSchema,
  TestSendRequestSchema,
  campaignErrorCode,
  isCampaignLocale,
} from "../contract";

describe("campaign contract", () => {
  it("applies create defaults", () => {
    const c = CampaignCreateSchema.parse({ name: "  Spring " });
    expect(c).toMatchObject({ name: "Spring", kind: "newsletter", batchSize: 150, sendIntervalMs: 250, productIds: [] });
  });

  it("rejects bad create input", () => {
    expect(CampaignCreateSchema.safeParse({ name: "" }).success).toBe(false);
    expect(CampaignCreateSchema.safeParse({ name: "a", batchSize: 5 }).success).toBe(false);
    expect(CampaignCreateSchema.safeParse({ name: "a", status: "sent" }).success).toBe(false);
  });

  it("segment: uppercases countries, caps lists at 50, rejects unknown keys", () => {
    expect(SegmentSchema.parse({ countries: ["br"] }).countries).toEqual(["BR"]);
    expect(SegmentSchema.safeParse({ countries: ["BRA"] }).success).toBe(false);
    expect(SegmentSchema.safeParse({ segments: Array(51).fill("x") }).success).toBe(false);
    expect(SegmentSchema.safeParse({ locales: ["fr"] }).success).toBe(false);
    expect(SegmentSchema.safeParse({ other: [] }).success).toBe(false);
    expect(AudiencePreviewRequestSchema.parse({}).segment).toEqual({});
  });

  it("update needs at least one field and cannot set status", () => {
    expect(CampaignUpdateSchema.safeParse({}).success).toBe(false);
    expect(CampaignUpdateSchema.safeParse({ name: "x" }).success).toBe(true);
    expect(CampaignUpdateSchema.safeParse({ status: "sent" }).success).toBe(false);
  });

  it("template limits", () => {
    expect(CampaignTemplateSchema.safeParse({ locale: "es", subject: "s", body: "" }).success).toBe(true);
    expect(CampaignTemplateSchema.safeParse({ locale: "fr", subject: "s", body: "" }).success).toBe(false);
    expect(CampaignTemplateSchema.safeParse({ locale: "en", subject: "s".repeat(201), body: "" }).success).toBe(false);
    expect(CampaignTemplateSchema.safeParse({ locale: "en", subject: "s", body: "x".repeat(50001) }).success).toBe(false);
  });

  it("test send allows at most 5 addresses", () => {
    const ok = Array.from({ length: 5 }, (_, i) => `a${i}@x.com`);
    expect(TestSendRequestSchema.safeParse({ recipients: ok }).success).toBe(true);
    expect(TestSendRequestSchema.safeParse({ recipients: [...ok, "b@x.com"] }).success).toBe(false);
    expect(TestSendRequestSchema.safeParse({ recipients: [] }).success).toBe(false);
  });

  it("schedule, recipients query, record result", () => {
    expect(ScheduleRequestSchema.safeParse({}).success).toBe(true);
    expect(ScheduleRequestSchema.safeParse({ scheduledAt: "nope" }).success).toBe(false);
    expect(RecipientsQuerySchema.parse({ page: "2" })).toMatchObject({ page: 2, pageSize: 50, format: "json" });
    expect(RecordResultSchema.safeParse({ id: "x", outcome: "sent" }).success).toBe(false);
    expect(
      RecordResultSchema.safeParse({ id: "3f0c1c0e-8b1e-4f57-9a43-2f2f0d4a9c11", outcome: "retry" }).success,
    ).toBe(true);
  });

  it("helpers", () => {
    expect(isCampaignLocale("pt-BR")).toBe(true);
    expect(isCampaignLocale("fr")).toBe(false);
    expect(campaignErrorCode("en_template_required")).toBe("en_template_required");
    expect(campaignErrorCode("boom")).toBeNull();
    expect(campaignErrorCode("campaign_not_active")).toBe("campaign_not_active");
    expect(CAMPAIGN_TOKEN_RE.test("a".repeat(64))).toBe(true);
    expect(CAMPAIGN_TOKEN_RE.test("A".repeat(64))).toBe(false);
  });
});
