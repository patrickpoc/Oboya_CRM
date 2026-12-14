import { describe, expect, it } from "vitest";
import type { CaptureAccountMatch } from "@/lib/crm/capture/contract";
import { applyMatchDefaults, blockedReason, buildCommit, isCountry, nominationApplies } from "../capture-logic";
import { newItem, type CaptureItem } from "../types";

const acct = (over: Partial<CaptureAccountMatch> = {}): CaptureAccountMatch => ({
  visible: true,
  id: "a1",
  name: "Acme",
  city: null,
  country: "BR",
  ownerName: null,
  unowned: false,
  match: "exact",
  reason: "name",
  score: 1,
  ...over,
});

function card(over: Partial<CaptureItem> = {}): CaptureItem {
  const base = newItem("card", "i1");
  return {
    ...base,
    status: "review",
    matchState: "done",
    fields: { ...base.fields, company: "Acme Ltda", lastName: "Costa", country: "br" },
    atlas: { choice: "skipped", ref: null, unavailable: false },
    ...over,
  };
}

describe("capture-logic", () => {
  it("validates 2-letter country codes", () => {
    expect(isCountry(" BR ")).toBe(true);
    expect(isCountry("BRA")).toBe(false);
    expect(isCountry("")).toBe(false);
  });

  it("blocks until Atlas is resolved and the CRM match is done", () => {
    const pending = card({ atlas: { choice: "pending", ref: null, unavailable: false } });
    expect(blockedReason(pending, true)).toBe("atlasPending");
    expect(blockedReason(pending, false)).toBeNull();
    expect(blockedReason(card({ matchState: "loading" }), false)).toBe("matching");
  });

  it("requires company, country and last name for new records", () => {
    const f = card().fields;
    expect(blockedReason(card({ fields: { ...f, company: " " } }), false)).toBe("company");
    expect(blockedReason(card({ fields: { ...f, country: "" } }), false)).toBe("country");
    expect(blockedReason(card({ fields: { ...f, lastName: "" } }), false)).toBe("lastName");
    expect(
      blockedReason(card({ account: { mode: "none", id: "", confirmSimilar: false }, contact: { mode: "none", id: "" } }), false),
    ).toBe("nothing");
  });

  it("blocks a new account on exact or unconfirmed similar matches", () => {
    const exact = card({ match: { accounts: [acct()], contacts: [] } });
    expect(blockedReason(exact, false)).toBe("exactAccount");
    const similar = card({ match: { accounts: [acct({ match: "similar" })], contacts: [] } });
    expect(blockedReason(similar, false)).toBe("confirmSimilar");
    expect(blockedReason({ ...similar, account: { ...similar.account, confirmSimilar: true } }, false)).toBeNull();
  });

  it("applies match defaults: visible exact is used, hidden exact drops to none", () => {
    const visible = applyMatchDefaults(card(), { accounts: [acct()], contacts: [] });
    expect(visible.account).toMatchObject({ mode: "existing", id: "a1" });
    const hidden = applyMatchDefaults(card(), { accounts: [acct({ visible: false, id: undefined })], contacts: [] });
    expect(hidden.account.mode).toBe("none");
    const none = applyMatchDefaults(card(), { accounts: [], contacts: [] });
    expect(none.account.mode).toBe("new");
    expect(none.contact.mode).toBe("new");
  });

  it("nomination applies to new or unowned existing accounts only", () => {
    expect(nominationApplies(card())).toBe(true);
    const owned = card({
      account: { mode: "existing", id: "a1", confirmSimilar: false },
      match: { accounts: [acct()], contacts: [] },
    });
    expect(nominationApplies(owned)).toBe(false);
    const unowned = { ...owned, match: { accounts: [acct({ unowned: true })], contacts: [] } };
    expect(nominationApplies(unowned)).toBe(true);
  });

  it("builds the commit payload with trimmed, uppercased values", () => {
    const base = card();
    const c = buildCommit({ ...base, comment: "  hi ", fields: { ...base.fields, city: " " } }, "ev1");
    expect(c.account).toMatchObject({ mode: "new", name: "Acme Ltda", country: "BR", city: undefined });
    expect(c.contact).toMatchObject({ mode: "new", lastName: "Costa" });
    expect(c.nominate).toEqual({ mode: "self" });
    expect(c.comment).toBe("hi");
    expect(c.eventId).toBe("ev1");
    expect(buildCommit(base, "").eventId).toBeUndefined();
  });
});
