"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ApiError } from "@/components/crm/common/api";
import { CAPTURE_COMMIT_ERROR_CODES, CAPTURE_FIELDS, type CaptureDraft } from "@/lib/crm/capture/contract";
import { splitDirectoryEntries } from "@/lib/crm/capture/directory";
import { ImageError, prepareImage } from "@/lib/crm/capture/image.client";
import { prepareOffline, recognizeText, terminateOcr } from "@/lib/crm/capture/ocr.client";
import { parseCard } from "@/lib/crm/capture/parse";
import type { Option } from "@/lib/crm/objects/types";
import { captureCommitApi } from "./capture-api";
import { blockedReason, buildCommit } from "./capture-logic";
import { CaptureQueue } from "./CaptureQueue";
import { CaptureReviewForm } from "./CaptureReviewForm";
import { EventPicker } from "./EventPicker";
import { ImageIntake, MAX_BATCH, type IntakeMode } from "./ImageIntake";
import { newItem, type CaptureItem } from "./types";

type Props = {
  events: Option[];
  initialEventId: string;
  users: Option[];
  atlasCountries: string[];
  defaultCountry: string;
};

const commitCode = (error: unknown): string => {
  if (!(error instanceof ApiError)) return "unavailable";
  if ((CAPTURE_COMMIT_ERROR_CODES as readonly string[]).includes(error.code)) return error.code;
  if (error.status === 403) return "forbidden";
  if (error.status === 409) return "exists";
  if (error.status === 429) return "rate_limited";
  if (error.status === 400 || error.status === 422) return "validation";
  return "unavailable";
};

function applyDraft(item: CaptureItem, draft: CaptureDraft, rawText: string, defaultCountry: string): CaptureItem {
  const fields = { ...item.fields };
  for (const f of CAPTURE_FIELDS) fields[f] = draft.fields[f] ?? "";
  if (!fields.country) fields.country = defaultCountry;
  return {
    ...item,
    fields,
    rawText,
    low: CAPTURE_FIELDS.filter((f) => draft.confidence[f] === "low" && fields[f]),
    status: "review",
    errorKey: undefined,
    account: { ...item.account, mode: fields.company ? "new" : "none" },
    contact: { ...item.contact, mode: fields.lastName ? "new" : "none" },
  };
}

export function CaptureWorkspace({ events: initialEvents, initialEventId, users, atlasCountries, defaultCountry }: Props) {
  const t = useTranslations("capture");
  const locale = useLocale();
  const [mode, setMode] = useState<IntakeMode>("single");
  const [chinese, setChinese] = useState(locale === "zh-CN");
  const [events, setEvents] = useState(initialEvents);
  const [eventId, setEventId] = useState(initialEventId);
  const [items, setItems] = useState<CaptureItem[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [notice, setNotice] = useState("");
  const [savingAll, setSavingAll] = useState(false);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const eventRef = useRef(eventId);
  eventRef.current = eventId;
  const chineseRef = useRef(chinese);
  chineseRef.current = chinese;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  useEffect(() => () => void terminateOcr(), []);

  const update = useCallback((id: string, fn: (item: CaptureItem) => CaptureItem) => {
    setItems((list) => list.map((i) => (i.id === id ? fn(i) : i)));
  }, []);

  /** Fill one placeholder from the first text and add one more item per extra entry (directory pages). */
  const expand = useCallback(
    (baseId: string, texts: string[]) => {
      setItems((list) => {
        const at = list.findIndex((i) => i.id === baseId);
        if (at < 0) return list;
        const base = list[at];
        const made = texts.map((text, n) =>
          applyDraft(n === 0 ? base : newItem(base.label, crypto.randomUUID()), parseCard(text, { defaultCountry }), text, defaultCountry),
        );
        return [...list.slice(0, at), ...made, ...list.slice(at + 1)];
      });
    },
    [defaultCountry],
  );

  const entriesOf = (text: string) => (modeRef.current === "directory" ? splitDirectoryEntries(text) : [text.trim()]).filter(Boolean);

  const addText = (text: string) => {
    const entries = entriesOf(text);
    if (!entries.length) return;
    const base = newItem(t("intake.pasteText"), crypto.randomUUID());
    setItems((list) => [...list, base]);
    setSelectedId(base.id);
    expand(base.id, entries);
  };

  const addFiles = (files: File[]) => {
    setNotice(files.length > MAX_BATCH ? t("intake.tooMany") : "");
    const bases = files.slice(0, MAX_BATCH).map((file) => ({ file, item: newItem(file.name, crypto.randomUUID()) }));
    setItems((list) => [...list, ...bases.map((b) => b.item)]);
    if (bases[0]) setSelectedId(bases[0].item.id);
    for (const { file, item } of bases) {
      void (async () => {
        update(item.id, (i) => ({ ...i, status: "reading" }));
        try {
          const image = await prepareImage(file);
          const text = await recognizeText(image, { chinese: chineseRef.current });
          const entries = entriesOf(text);
          if (!entries.length) update(item.id, (i) => ({ ...i, status: "error", errorKey: "noText" }));
          else expand(item.id, entries);
        } catch (error) {
          if (error instanceof ImageError && error.code !== "decode_failed") {
            setNotice(t(error.code === "unsupported" ? "intake.unsupportedFile" : "intake.fileTooLarge"));
            setItems((list) => list.filter((i) => i.id !== item.id));
          } else {
            update(item.id, (i) => ({ ...i, status: "error", errorKey: "failed" }));
          }
        }
      })();
    }
  };

  const save = useCallback(
    async (id: string) => {
      const item = itemsRef.current.find((i) => i.id === id);
      if (!item || item.status === "saving" || item.status === "saved") return;
      const sentEvent = eventRef.current;
      update(id, (i) => ({ ...i, status: "saving", errorKey: undefined }));
      try {
        const result = await captureCommitApi(buildCommit(item, sentEvent));
        update(id, (i) => ({ ...i, status: "saved", result, resultEventId: sentEvent }));
      } catch (error) {
        update(id, (i) => ({ ...i, status: "error", errorKey: commitCode(error) }));
      }
    },
    [update],
  );

  const atlasOn = (item: CaptureItem) => atlasCountries.includes(item.fields.country.trim().toUpperCase());
  const ready = items.filter((i) => i.status === "ready" && !blockedReason(i, atlasOn(i)));
  const saveAll = async () => {
    setSavingAll(true);
    for (const item of ready) await save(item.id);
    setSavingAll(false);
  };

  const selected = items.find((i) => i.id === selectedId) ?? null;
  const nextId = items.find((i) => i.id !== selectedId && i.status !== "saved")?.id;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <div className="space-y-4">
        <ImageIntake
          mode={mode}
          onMode={setMode}
          chinese={chinese}
          onChinese={setChinese}
          onFiles={addFiles}
          onText={addText}
          onPrepare={(onProgress) => prepareOffline(chinese, (fraction) => onProgress(fraction))}
        />
        {notice ? <p className="text-sm text-oboya-orange">{notice}</p> : null}
        <EventPicker
          events={events}
          value={eventId}
          onChange={setEventId}
          onCreated={(e) => setEvents((list) => [e, ...list])}
          defaultCountry={defaultCountry}
        />
        {items.length > 0 ? (
          <CaptureQueue
            items={items}
            selectedId={selectedId}
            readyCount={ready.length}
            saving={savingAll}
            onSelect={setSelectedId}
            onRemove={(id) => {
              setItems((list) => list.filter((i) => i.id !== id));
              if (id === selectedId) setSelectedId("");
            }}
            onSaveAll={() => void saveAll()}
          />
        ) : null}
      </div>
      <div className="min-w-0">
        {selected ? (
          <CaptureReviewForm
            key={selected.id}
            item={selected}
            atlasConfigured={atlasOn(selected)}
            users={users}
            update={(fn) => update(selected.id, fn)}
            onSave={() => void save(selected.id)}
            onNext={nextId ? () => setSelectedId(nextId) : null}
          />
        ) : null}
      </div>
    </div>
  );
}
