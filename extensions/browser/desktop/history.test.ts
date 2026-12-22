import { expect, it, vi } from "vite-plus/test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "otter-history-"));
vi.mock("electron", () => ({ app: { getPath: () => home } }));
vi.mock("./ipc.ts", () => ({ handleBrowser: vi.fn() }));

it("skips damaged history entries and retains additional visit fields", async () => {
  try {
    const visit = { url: "https://example.test", title: "Example", time: 5, source: "extension" };
    fs.writeFileSync(
      path.join(home, "Browser History.json"),
      JSON.stringify([null, visit, { ...visit, time: "bad" }]),
    );
    const { searchHistory } = await import("./history.ts");
    expect(searchHistory("", 10)).toEqual([visit]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
