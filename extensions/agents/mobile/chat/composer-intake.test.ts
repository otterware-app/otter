import { describe, expect, it, vi } from "vite-plus/test";

import type { PhoneFile } from "./attachment-files.ts";
import { composerIntake } from "./composer-intake.ts";

const photo: PhoneFile = { name: "Photo.png", type: "image/png", size: 5, uri: "file:///photo" };
const document: PhoneFile = { name: "note.txt", type: "text/plain", size: 9, uri: "file:///note" };

function tray() {
  const add = vi.fn(async (_files: PhoneFile[]) => {});
  const discard = vi.fn();
  const fail = vi.fn();
  return { add, discard, fail, intake: composerIntake({ add, discard, fail }) };
}

describe("composer file intake", () => {
  it("holds Send until both the picker and a multi-image paste finish", async () => {
    const { add, intake } = tray();
    const { signal } = new AbortController();
    const next = Promise.withResolvers<PhoneFile[]>();
    const picking = intake.pick(signal, () => next.promise);
    expect(intake.busy()).toBe(true);
    intake.pasteStart(signal);
    intake.pasteImage(photo);
    next.resolve([document]);
    await picking;
    expect(intake.busy()).toBe(true);
    intake.pasteImage(photo);
    intake.pasteEnd();
    expect(intake.busy()).toBe(false);
    expect(add.mock.calls).toEqual([[[photo]], [[document]], [[photo]]]);
  });

  it("discards late temporary files after leaving and lets a new focus accept files", async () => {
    const { add, discard, fail, intake } = tray();
    const old = new AbortController();
    const picking = intake.pick(old.signal, async () => [document]);
    intake.pasteStart(old.signal);
    old.abort();
    intake.pasteImage(photo);
    intake.pasteFailed("Late failure");
    intake.pasteEnd();
    await picking;
    expect(discard.mock.calls).toEqual([[photo], [document]]);
    expect(fail).not.toHaveBeenCalled();
    expect(add).not.toHaveBeenCalled();
    await intake.pick(new AbortController().signal, async () => [photo]);
    expect(add).toHaveBeenCalledExactlyOnceWith([photo]);
  });

  it("reports picker failure once and does not leave Send blocked", async () => {
    const { intake, fail } = tray();
    await intake.pick(new AbortController().signal, async () => {
      throw new Error("Cannot read photo");
    });
    expect(fail).toHaveBeenCalledExactlyOnceWith("Cannot read photo");
    expect(intake.busy()).toBe(false);
  });
});
