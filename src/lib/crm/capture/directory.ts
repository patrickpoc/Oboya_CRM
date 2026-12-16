/**
 * Split OCR text of a directory page (several people/companies) into one text
 * per entry, to be fed to parseCard(). Pure and heuristic.
 */

const EMAIL = /[\p{L}\p{N}._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/iu;
const PHONE = /(?:\+|\b00)?\(?\d[\d\s().-]{6,}\d/;

function anchors(line: string): ("email" | "phone")[] {
  const kinds: ("email" | "phone")[] = [];
  if (EMAIL.test(line)) kinds.push("email");
  if (PHONE.test(line.replace(EMAIL, " "))) kinds.push("phone");
  return kinds;
}

export function splitDirectoryEntries(text: string): string[] {
  const clean = (text ?? "").replace(/\r/g, "").trim();
  if (!clean) return [];

  // 1. Blank-line separated blocks; a block without email/phone belongs with the block after it (or before it at the end).
  const blocks = clean.split(/\n[ \t]*\n+/).map((b) => b.trim()).filter(Boolean);
  if (blocks.length > 1) {
    const entries: string[] = [];
    let pending = "";
    for (const block of blocks) {
      const joined = pending ? `${pending}\n${block}` : block;
      if (block.split("\n").some((l) => anchors(l).length)) {
        entries.push(joined);
        pending = "";
      } else pending = joined;
    }
    if (pending) {
      if (entries.length) entries[entries.length - 1] += `\n${pending}`;
      else entries.push(pending);
    }
    return entries;
  }

  // 2. One block: start a new entry when an email/phone repeats.
  const entries: string[][] = [[]];
  let seen = new Set<string>();
  let lastAnchor = -1;
  for (const line of clean.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const kinds = anchors(line);
    const current = entries[entries.length - 1];
    if (kinds.some((k) => seen.has(k)) && lastAnchor >= 0) {
      const carried = current.splice(lastAnchor + 1);
      entries.push(carried);
      seen = new Set();
      lastAnchor = -1;
    }
    const target = entries[entries.length - 1];
    target.push(line);
    if (kinds.length) {
      kinds.forEach((k) => seen.add(k));
      lastAnchor = target.length - 1;
    }
  }
  return entries.map((e) => e.join("\n")).filter(Boolean);
}
