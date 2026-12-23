import * as Effect from "effect/Effect";
import { describe, expect, it } from "vite-plus/test";

import * as XLSX from "@e965/xlsx";

import { delimited, documentKind, emailPage, patchWorkbook, slugFor } from "./drive.ts";
import type { DriveFolder } from "../shared/operations.ts";
import { folderAt, previewQuery, trailTo } from "../shared/documents.ts";
import { parseDelimited } from "../shared/table.ts";

describe("slugFor", () => {
  it("makes a valid Otter Drive slug with a random tail", () => {
    const slug = Effect.runSync(slugFor("Q3 Report — Final (v2).xlsx"));
    expect(slug).toMatch(/^q3-report-final-v2-xlsx-[a-z0-9]{3}$/);
    expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it("falls back when the title has no letters or digits", () => {
    expect(Effect.runSync(slugFor("—"))).toMatch(/^email-[a-z0-9]{3}$/);
  });

  it("stays within Otter Drive's 80 characters", () => {
    expect(Effect.runSync(slugFor("a".repeat(300))).length).toBeLessThanOrEqual(80);
  });
});

describe("emailPage", () => {
  it("escapes a text body and the subject", () => {
    const page = emailPage("<Hi>", null, "a < b & c");
    expect(page).toContain("<title>&lt;Hi&gt;</title>");
    expect(page).toContain("a &lt; b &amp; c");
  });
});

describe("documentKind", () => {
  it("shows each file the way Otter Drive does", () => {
    expect(documentKind("text/markdown", "README.md")).toBe("markdown");
    expect(documentKind("text/plain", "notes.txt")).toBe("text");
    expect(documentKind("text/csv", "q3.csv")).toBe("table");
    expect(documentKind("application/octet-stream", "q3.tsv")).toBe("table");
    expect(
      documentKind("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "q3"),
    ).toBe("workbook");
    expect(documentKind("video/mp4", "CleanShot.mp4")).toBe("video");
    expect(documentKind("application/octet-stream", "clip.mov")).toBe("video");
    expect(documentKind("image/png", "chart.png")).toBe("image");
    expect(documentKind("", "Photo.HEIC")).toBe("image");
    expect(documentKind("", "config.json")).toBe("text");
  });

  it("goes by a table or text it is told of before a name that says otherwise", () => {
    expect(documentKind("text/csv", "notes.md")).toBe("table");
    expect(documentKind("text/plain", "movie.mp4")).toBe("text");
    expect(documentKind("image/png", "clip.mov")).toBe("video");
    expect(documentKind("video/mp4", "photo.png")).toBe("video");
    expect(documentKind("TEXT/MARKDOWN; charset=utf-8", "readme")).toBe("markdown");
  });

  it("frames the rest: pages, sites, PDFs, audio", () => {
    expect(documentKind("text/html; charset=utf-8", "index.html")).toBe("frame");
    expect(documentKind("application/pdf", "deck.pdf")).toBe("frame");
    expect(documentKind("audio/mpeg", "memo.mp3")).toBe("frame");
  });
});

describe("delimited", () => {
  it("quotes only the cells that need it, and reads back the same", () => {
    const rows = [
      ["name", "note"],
      ["Ada", 'said "hi", then left'],
      ["Bob", "two\nlines"],
    ];
    const csv = delimited(rows, ",");
    expect(csv).toBe('name,note\r\nAda,"said ""hi"", then left"\r\nBob,"two\nlines"');
    expect(parseDelimited(csv, ",")).toEqual(rows);
  });

  it("quotes a tab in a TSV cell", () => {
    expect(delimited([["a\tb", "c"]], "\t")).toBe('"a\tb"\tc');
  });
});

describe("patchWorkbook", () => {
  it("rewrites only the cells that changed, keeping the others' types and formats", async () => {
    const ws = XLSX.utils.aoa_to_sheet([
      ["code", "amount", "note"],
      ["00123", 1234.5, "old"],
    ]);
    ws.B2!.z = "#,##0.00";
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, ws, "Data");
    const original = new Uint8Array(XLSX.write(book, { bookType: "xlsx", type: "array" }));
    const shown = XLSX.utils.sheet_to_json<string[]>(
      XLSX.read(original, { type: "array", cellNF: true }).Sheets.Data!,
      { header: 1, defval: "", raw: false },
    );
    expect(shown[1]).toEqual(["00123", "1,234.50", "old"]);
    const rows = shown.map((r) => r.map(String));
    rows[1]![2] = "new";
    rows.push(["", "42", ""]);

    const saved = XLSX.read(await patchWorkbook(original, [{ name: "Data", rows }]), {
      type: "array",
      cellNF: true,
    }).Sheets.Data!;
    expect(saved.A2).toMatchObject({ t: "s", v: "00123" });
    expect(saved.B2).toMatchObject({ t: "n", v: 1234.5, z: "#,##0.00" });
    expect(saved.C2).toMatchObject({ t: "s", v: "new" });
    expect(saved.B3).toMatchObject({ t: "n", v: 42 });
  });
});

describe("previewQuery", () => {
  const staleTime = (data: object, dataUpdatedAt = 1_000_000) =>
    previewQuery("a1", undefined, 3).staleTime({ state: { data: data as never, dataUpdatedAt } });

  it("asks again a minute before Drive's link lapses, and never for what's kept", () => {
    const expiresAt = new Date(1_000_000 + 90_000).toISOString();
    expect(staleTime({ kind: "frame", url: "https://x/raw/session/g", expiresAt })).toBe(30_000);
    expect(staleTime({ kind: "frame", url: "https://x/raw/session/g", expiresAt }, 1_100_000)).toBe(
      0,
    );
    expect(staleTime({ kind: "frame", url: "file:///app/otter-drive/files/x.pdf" })).toBe(Infinity);
    expect(staleTime({ kind: "markdown", text: "", truncated: false })).toBe(Infinity);
  });
});

describe("where a location leads", () => {
  const at = (id: string, parentId: string | null, kind: DriveFolder["kind"] = "folder") =>
    ({ id, parentId, kind }) as DriveFolder;
  const mine = at("mine", null, "personal");
  const shared = at("shared", null, "shared");
  const child = at("child", "shared");
  const grandchild = at("grandchild", "child");
  const list = [shared, mine, grandchild, child];

  it("opens My Drive for a folder that isn't there, else the first drive", () => {
    expect(folderAt(list, "child")).toBe(child);
    expect(folderAt(list, "gone")).toBe(mine);
    expect(folderAt([child, shared], "gone")).toBe(shared);
    expect(folderAt([child], "gone")).toBeNull();
  });

  it("goes from the drive down to the folder, as far as it knows the way", () => {
    expect(trailTo(list, grandchild)).toEqual([shared, child, grandchild]);
    expect(trailTo([child], child)).toEqual([child]);
  });

  it("doesn't go round forever", () => {
    const a = at("a", "b");
    expect(trailTo([a, at("b", "a")], a)).toHaveLength(50);
  });
});
