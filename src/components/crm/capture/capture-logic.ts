import type { CaptureCommitRequest, CaptureMatchResponse } from "@/lib/crm/capture/contract";
import type { CaptureItem } from "./types";

/** Pure decisions of the wizard: kept out of the components so they stay small. */

export const isCountry = (v: string) => /^[A-Za-z]{2}$/.test(v.trim());

export function accountIsUnowned(item: CaptureItem): boolean {
  return !!item.match?.accounts.find((a) => a.visible && a.id === item.account.id)?.unowned;
}

/** Owner nomination only applies to a new account or an existing account without an active owner. */
export function nominationApplies(item: CaptureItem): boolean {
  return item.account.mode === "new" || (item.account.mode === "existing" && accountIsUnowned(item));
}

/** Initial picks after a match answer: use a visible exact match, drop to "none" for a hidden one. */
export function applyMatchDefaults(item: CaptureItem, match: CaptureMatchResponse): CaptureItem {
  const exactAccount = match.accounts.find((a) => a.match === "exact");
  const exactContact = match.contacts.find((c) => c.match === "exact");
  const account = { ...item.account, confirmSimilar: false };
  if (exactAccount?.visible && exactAccount.id) Object.assign(account, { mode: "existing", id: exactAccount.id });
  else if (exactAccount) Object.assign(account, { mode: "none", id: "" });
  else Object.assign(account, { mode: item.fields.company.trim() ? "new" : "none", id: "" });
  const contact = { ...item.contact };
  if (exactContact?.visible && exactContact.id) Object.assign(contact, { mode: "existing", id: exactContact.id });
  else if (exactContact) Object.assign(contact, { mode: "none", id: "" });
  else Object.assign(contact, { mode: item.fields.lastName.trim() ? "new" : "none", id: "" });
  return { ...item, match, matchState: "done", account, contact };
}

/** The first thing stopping a card from being saved, as a `capture.review.blocked.*` key; null when it can be saved. */
export function blockedReason(item: CaptureItem, atlasConfigured: boolean): string | null {
  if (atlasConfigured && !item.atlas.unavailable && item.atlas.choice === "pending") return "atlasPending";
  if (item.matchState === "loading" || item.matchState === "idle") return "matching";
  const { account, contact, fields, match } = item;
  if (account.mode === "none" && contact.mode === "none") return "nothing";
  if (account.mode === "new" && !fields.company.trim()) return "company";
  if (account.mode === "new" && !isCountry(fields.country)) return "country";
  if (account.mode === "existing" && !account.id) return "nothing";
  if (contact.mode === "new" && !fields.lastName.trim()) return "lastName";
  if (contact.mode === "existing" && !contact.id) return "nothing";
  if (account.mode === "new" && match) {
    if (match.accounts.some((a) => a.match === "exact")) return "exactAccount";
    if (match.accounts.length > 0 && !account.confirmSimilar) return "confirmSimilar";
  }
  if (contact.mode === "new" && match?.contacts.some((c) => c.match === "exact")) return "exactContact";
  if (nominationApplies(item) && item.nominate.mode === "user" && !item.nominate.userId) return "nominee";
  return null;
}

export function buildCommit(item: CaptureItem, eventId: string): CaptureCommitRequest {
  const f = item.fields;
  const v = (s: string) => s.trim() || undefined;
  return {
    captureKey: item.captureKey,
    account:
      item.account.mode === "new"
        ? {
            mode: "new",
            name: f.company.trim(),
            country: f.country.trim().toUpperCase(),
            city: v(f.city),
            state: v(f.state),
            street: v(f.street),
            postalCode: v(f.postalCode),
            website: v(f.website),
            phone: v(f.phone),
            taxId: v(item.atlas.ref?.registration ?? f.registration),
            atlasRef: item.atlas.ref?.atlasRef,
          }
        : item.account.mode === "existing"
          ? { mode: "existing", id: item.account.id }
          : { mode: "none" },
    contact:
      item.contact.mode === "new"
        ? {
            mode: "new",
            firstName: v(f.firstName),
            lastName: f.lastName.trim(),
            title: v(f.title),
            email: v(f.email),
            phone: v(f.phone),
            mobile: v(f.mobile),
          }
        : item.contact.mode === "existing"
          ? { mode: "existing", id: item.contact.id }
          : { mode: "none" },
    nominate:
      nominationApplies(item) && item.nominate.mode !== "none"
        ? item.nominate.mode === "user"
          ? { mode: "user", userId: item.nominate.userId }
          : { mode: "self" }
        : { mode: "none" },
    comment: v(item.comment),
    eventId: eventId || undefined,
  };
}
