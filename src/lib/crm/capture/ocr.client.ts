import type { Worker } from "tesseract.js";

/**
 * In-browser OCR. tesseract.js is loaded with a dynamic import() so it never
 * lands in the shared bundle, and this module must only be used from client
 * components (never from server code). One shared worker, sequential queue.
 */

export type OcrLang = "eng" | "por" | "spa" | "chi_sim";
export type OcrProgress = (fraction: number, status: string) => void;

/** eng+por+spa always; chi_sim only when asked (largest pack). */
export function ocrLanguages(chinese: boolean): OcrLang[] {
  return chinese ? ["eng", "por", "spa", "chi_sim"] : ["eng", "por", "spa"];
}

let workerPromise: Promise<Worker> | null = null;
let workerKey = "";
let listener: OcrProgress | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function getWorker(langs: OcrLang[]): Promise<Worker> {
  const key = langs.join("+");
  if (workerPromise && workerKey === key) return workerPromise;
  await terminateOcr();
  workerKey = key;
  const created = import("tesseract.js").then(({ createWorker }) =>
    createWorker(langs, 1, {
      // Self-hosted (scripts/copy-tesseract-assets.mjs): nothing loads from a CDN.
      workerPath: "/tesseract/worker.min.js",
      corePath: "/tesseract/core",
      langPath: "/tesseract/lang",
      logger: (m) => listener?.(typeof m.progress === "number" ? m.progress : 0, m.status),
    }),
  );
  workerPromise = created;
  created.catch(() => {
    if (workerPromise === created) workerPromise = null;
  });
  return created;
}

function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

/** Recognize text from an image; calls are serialized on the shared worker. */
export function recognizeText(image: Blob, opts: { chinese?: boolean; onProgress?: OcrProgress } = {}): Promise<string> {
  return enqueue(async () => {
    listener = opts.onProgress ?? null;
    try {
      const worker = await getWorker(ocrLanguages(!!opts.chinese));
      const { data } = await worker.recognize(image);
      return data.text ?? "";
    } finally {
      listener = null;
    }
  });
}

/** Pre-download the language packs (cached by tesseract.js in IndexedDB) for poor connectivity. */
export function prepareOffline(chinese: boolean, onProgress?: OcrProgress): Promise<void> {
  return enqueue(async () => {
    listener = onProgress ?? null;
    try {
      await getWorker(ocrLanguages(chinese));
    } finally {
      listener = null;
    }
  });
}

export async function terminateOcr(): Promise<void> {
  const current = workerPromise;
  workerPromise = null;
  workerKey = "";
  if (current) await current.then((w) => w.terminate()).catch(() => undefined);
}
