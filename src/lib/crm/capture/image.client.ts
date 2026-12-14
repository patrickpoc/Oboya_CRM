/** Browser-only image preparation for OCR: EXIF orientation applied, long side <= 2000 px. */

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_IMAGE_SIDE = 2000;

export type ImageErrorCode = "unsupported" | "too_large" | "decode_failed";
export class ImageError extends Error {
  constructor(readonly code: ImageErrorCode) {
    super(code);
  }
}

/** Pure size math, exported for tests. */
export function fitWithin(width: number, height: number, max = MAX_IMAGE_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export async function prepareImage(file: File): Promise<Blob> {
  if (!file.type.startsWith("image/")) throw new ImageError("unsupported");
  if (file.size > MAX_IMAGE_BYTES) throw new ImageError("too_large");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new ImageError("decode_failed");
  }
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new ImageError("decode_failed");
    ctx.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new ImageError("decode_failed");
    return blob;
  } finally {
    bitmap.close();
  }
}
