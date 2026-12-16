/** Trim, drop empties and case-insensitive duplicates (first casing wins), then join. */
export function joinUnique(values: Array<string | null | undefined>, sep = " / "): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const t = v?.trim();
    if (!t) continue;
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out.join(sep);
}
