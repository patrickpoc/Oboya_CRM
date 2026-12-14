import { describe, expect, it } from "vitest";
import { ICONS, messageValues } from "../NotificationBell";
import { NOTIFICATION_KIND_META, NOTIFICATION_KINDS } from "@/lib/crm/notifications/kinds";

describe("messageValues", () => {
  it("formats ISO date params as UTC dates and leaves others raw", () => {
    const fmt = (d: Date) => `F:${d.toISOString()}`;
    expect(messageValues({ date: "2026-12-14", name: "2026-12-14" }, fmt)).toMatchObject({
      date: "F:2026-12-14T00:00:00.000Z",
      name: "2026-12-14",
    });
    expect(messageValues({ date: "soon" }, fmt).date).toBe("soon");
  });
});

describe("NotificationBell icons", () => {
  it("has an icon for every notification kind", () => {
    for (const kind of NOTIFICATION_KINDS) {
      expect(ICONS[NOTIFICATION_KIND_META[kind].icon], kind).toBeDefined();
    }
  });
});
