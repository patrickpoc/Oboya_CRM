import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { splitDirectoryEntries } from "../directory";
import { parseCard } from "../parse";

const fixture = (name: string) => readFileSync(join(__dirname, "fixtures", name), "utf8");

describe("splitDirectoryEntries", () => {
  it("splits a blank-line separated page into 3 entries", () => {
    const entries = splitDirectoryEntries(fixture("directory.txt"));
    expect(entries).toHaveLength(3);
    expect(parseCard(entries[1]).fields).toMatchObject({ lastName: "Alves", email: "pedro@campoverde.com.br", country: "BR" });
  });

  it("splits by repeated email when there are no blank lines", () => {
    const text = fixture("directory.txt").replace(/\n\n/g, "\n");
    const entries = splitDirectoryEntries(text);
    expect(entries).toHaveLength(3);
    expect(entries[2]).toContain("Rita Gomes");
    expect(entries[1]).not.toContain("Rita");
  });

  it("handles empty and single-entry text", () => {
    expect(splitDirectoryEntries("")).toEqual([]);
    expect(splitDirectoryEntries(fixture("us.txt"))).toHaveLength(1);
  });
});
