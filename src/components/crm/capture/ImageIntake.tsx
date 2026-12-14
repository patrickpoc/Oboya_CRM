"use client";

import { useRef, useState } from "react";
import { Camera, Download, ImagePlus, Type } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export const INTAKE_MODES = ["single", "batch", "directory"] as const;
export type IntakeMode = (typeof INTAKE_MODES)[number];
export const MAX_BATCH = 30;

/** Camera (`capture="environment"`), multi-file upload, paste text, mode and language toggles. */
export function ImageIntake({
  mode,
  onMode,
  chinese,
  onChinese,
  onFiles,
  onText,
  onPrepare,
}: {
  mode: IntakeMode;
  onMode: (m: IntakeMode) => void;
  chinese: boolean;
  onChinese: (v: boolean) => void;
  onFiles: (files: File[]) => void;
  onText: (text: string) => void;
  onPrepare: (onProgress: (fraction: number) => void) => Promise<void>;
}) {
  const t = useTranslations("capture.intake");
  const camera = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [prep, setPrep] = useState<"idle" | "busy" | "done">("idle");
  const [percent, setPercent] = useState(0);

  const pick = (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) onFiles(mode === "single" ? files.slice(0, 1) : files);
  };

  return (
    <div className="space-y-4 rounded-xl border bg-white p-4">
      <div role="group" aria-label={t("modeSingle")} className="inline-flex w-full rounded-lg border p-0.5 sm:w-auto">
        {INTAKE_MODES.map((m) => (
          <button
            key={m}
            type="button"
            aria-pressed={mode === m}
            onClick={() => onMode(m)}
            className={cn(
              "flex-1 rounded-md px-3 py-1.5 text-sm sm:flex-none",
              mode === m ? "bg-oboya-blue text-white" : "text-oboya-blue-dark hover:bg-oboya-soft-white",
            )}
          >
            {t(m === "single" ? "modeSingle" : m === "batch" ? "modeBatch" : "modeDirectory")}
          </button>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" data-testid="capture-camera" onChange={(e) => pick(e.currentTarget)} />
        <input ref={upload} type="file" accept="image/*" multiple={mode !== "single"} className="hidden" data-testid="capture-upload" onChange={(e) => pick(e.currentTarget)} />
        <Button type="button" className="flex-1 sm:flex-none" onClick={() => camera.current?.click()}>
          <Camera className="size-4" /> {t("takePhoto")}
        </Button>
        <Button type="button" variant="outline" className="flex-1 sm:flex-none" onClick={() => upload.current?.click()}>
          <ImagePlus className="size-4" /> {t("uploadImages")}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <Label className="flex items-center gap-2">
          <Switch checked={chinese} onCheckedChange={onChinese} />
          {t("languageChinese")}
        </Label>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={prep === "busy"}
          onClick={async () => {
            setPrep("busy");
            setPercent(0);
            try {
              await onPrepare((f) => setPercent(Math.round(f * 100)));
              setPrep("done");
            } catch {
              setPrep("idle");
            }
          }}
        >
          <Download className="size-4" /> {prep === "busy" ? `${t("preparing")} ${percent}%` : t("prepareOffline")}
        </Button>
        {prep === "done" ? <span className="text-oboya-green">{t("prepared")}</span> : null}
      </div>

      <div className="space-y-2">
        <Label htmlFor="capture-paste">{t("pasteText")}</Label>
        <Textarea id="capture-paste" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("pasteTextPlaceholder")} />
        <Button
          type="button"
          variant="outline"
          disabled={!text.trim()}
          onClick={() => {
            onText(text);
            setText("");
          }}
        >
          <Type className="size-4" /> {t("pasteText")}
        </Button>
      </div>
    </div>
  );
}
