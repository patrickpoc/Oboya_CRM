import { CAPTURE_FIELDS, type AtlasSearchResult, type CaptureCommitResponse, type CaptureField, type CaptureMatchResponse } from "@/lib/crm/capture/contract";

export type ItemStatus = "pending" | "reading" | "review" | "ready" | "saving" | "saved" | "error";
export type AtlasChoice = "pending" | "selected" | "skipped";
export type PickMode = "new" | "existing" | "none";
export type Nomination = { mode: "none" | "self" | "user"; userId: string };

export type CaptureItem = {
  id: string;
  captureKey: string;
  atlasKey: string;
  label: string;
  status: ItemStatus;
  /** Translation key suffix (capture.ocr.*) or a commit error code, shown on `error`. */
  errorKey?: string;
  rawText: string;
  fields: Record<CaptureField, string>;
  low: CaptureField[];
  atlas: { choice: AtlasChoice; ref: AtlasSearchResult | null; unavailable: boolean };
  matchState: "idle" | "loading" | "done" | "error";
  match: CaptureMatchResponse | null;
  account: { mode: PickMode; id: string; confirmSimilar: boolean };
  contact: { mode: PickMode; id: string };
  nominate: Nomination;
  comment: string;
  result: CaptureCommitResponse | null;
  resultEventId: string;
};

export const emptyFields = (): Record<CaptureField, string> =>
  Object.fromEntries(CAPTURE_FIELDS.map((f) => [f, ""])) as Record<CaptureField, string>;

export function newItem(label: string, id: string): CaptureItem {
  return {
    id,
    captureKey: crypto.randomUUID(),
    atlasKey: crypto.randomUUID(),
    label,
    status: "pending",
    rawText: "",
    fields: emptyFields(),
    low: [],
    atlas: { choice: "pending", ref: null, unavailable: false },
    matchState: "idle",
    match: null,
    account: { mode: "new", id: "", confirmSimilar: false },
    contact: { mode: "new", id: "" },
    nominate: { mode: "self", userId: "" },
    comment: "",
    result: null,
    resultEventId: "",
  };
}
