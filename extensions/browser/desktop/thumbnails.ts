import * as Effect from "effect/Effect";
import { attempt } from "@otter/runtime/effects";
import { handleBrowser } from "./ipc.ts";
import { webContents, type WebContents } from "electron";

/** A picture of each tab, for the ⌃Tab switcher: a hidden page can't be captured, so it's kept. */
const thumbnails = new Map<number, string>();
let activeThumbnailTabId = -1;

const capture = Effect.fnUntraced(function* (contents: WebContents) {
  if (contents.isDestroyed()) return;
  // A page that isn't drawn (a hidden tab) never answers: keep its last picture.
  const image = yield* attempt(() => contents.capturePage()).pipe(
    Effect.timeout(150),
    Effect.orElseSucceed(() => null),
  );
  if (!image || image.isEmpty() || contents.isDestroyed()) return;
  // PNG: a page without a background of its own is transparent, which JPEG would make black.
  thumbnails.set(contents.id, image.resize({ width: 320 }).toDataURL());
});

export function trackThumbnail(contents: WebContents): void {
  const id = contents.id;
  contents.on("did-stop-loading", () => {
    Effect.runFork(
      Effect.gen(function* () {
        yield* Effect.sleep(600);
        if (id === activeThumbnailTabId) yield* capture(contents);
      }),
    );
  });
  contents.once("destroyed", () => thumbnails.delete(id));
}

export function setThumbnailActiveTab(id: number): void {
  activeThumbnailTabId = id;
}

/** The tab being left: captured before it's hidden, as far as it still can be. */
export function leavingTab(id: number): void {
  const contents = webContents.fromId(id);
  if (contents) Effect.runFork(capture(contents));
}

export function setupThumbnails(): void {
  handleBrowser("browser:thumbnails", async (_event, ids: unknown) => {
    if (!Array.isArray(ids)) return {};
    // Only capture the currently visible tab; hidden tabs never resolve capturePage() and
    // would otherwise stall Ctrl+Tab for the full timeout.
    const active =
      activeThumbnailTabId >= 0 && ids.includes(activeThumbnailTabId)
        ? webContents.fromId(activeThumbnailTabId)
        : undefined;
    if (active) await Effect.runPromise(capture(active));
    return Object.fromEntries(ids.map((id) => [id, thumbnails.get(id as number) ?? null]));
  });
}
