import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { set } from "./chat-state.ts";

const notice = vi.hoisted(() => vi.fn());
vi.mock("@otter/client/host", () => ({ host: () => ({ notice }) }));
const agentApi = vi.hoisted(() => ({
  stageAttachments: vi.fn(),
  stagedAttachmentUri: vi.fn(),
}));
vi.mock("./api.ts", () => ({ agentApi }));

const {
  attachmentProblem,
  attachmentTray,
  extensionOf,
  isImage,
  MAX_ATTACHMENTS,
  sentImageSource,
} = await import("./chat-attachments.ts");

const MB = 1024 * 1024;

type Phone = { uri: string; name: string; type: string; size: number };
const png = (n: number): Phone => ({
  uri: `file:///tmp/Pasted/${n}.png`,
  name: "Pasted image.png",
  type: "image/png",
  size: 1,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function tray(overrides: { bytes?: (file: Phone) => Promise<Uint8Array> } = {}) {
  const discard = vi.fn<(file: Phone) => void>();
  const io = {
    bytes: overrides.bytes ?? (async () => new Uint8Array([1])),
    preview: (file: Phone) => file.uri,
    thumbnail: async () => "data:image/jpeg;base64,AAA",
    discard,
  };
  return { tray: attachmentTray(() => io), discard };
}

describe("attachments", () => {
  it("takes GIF, JPEG, PNG and WebP as images, by type or, without one, by name", () => {
    expect(isImage({ name: "a", type: "image/png", size: 1 })).toBe(true);
    expect(isImage({ name: "a.JPG", type: "", size: 1 })).toBe(true);
    expect(isImage({ name: "a.jpg", type: "text/plain", size: 1 })).toBe(false);
  });

  it("refuses other images, empty files, and files over the limit", () => {
    expect(attachmentProblem({ name: "a.bmp", type: "image/bmp", size: 1 })).toMatch(
      /not a supported image/,
    );
    expect(attachmentProblem({ name: "a.heic", type: "image/heic", size: 1 })).toBeNull();
    expect(attachmentProblem({ name: "a.txt", type: "text/plain", size: 0 })).toMatch(/empty/);
    expect(attachmentProblem({ name: "a.png", type: "image/png", size: 10 * MB + 1 })).toMatch(
      /10 MB/,
    );
    expect(attachmentProblem({ name: "a.pdf", type: "application/pdf", size: 50 * MB })).toBeNull();
    expect(
      attachmentProblem({ name: "a.pdf", type: "application/pdf", size: 50 * MB + 1 }),
    ).toMatch(/50 MB/);
  });

  it("names a file's extension", () => {
    expect(extensionOf("report.pdf")).toBe("PDF");
    expect(extensionOf(".env")).toBe("File");
    expect(extensionOf("archive.")).toBe("File");
  });
});

describe("attachmentTray", () => {
  let staged = 0;
  beforeEach(() => {
    set({ owner: { id: "copy-a", userId: "a", legacy: false } });
    notice.mockClear();
    agentApi.stageAttachments.mockClear();
    staged = 0;
    agentApi.stageAttachments.mockImplementation(async (items: { name: string }[]) => ({
      attachments: items.map((item) => ({
        id: `id-${++staged}`,
        name: item.name,
        mime: "image/png",
        size: 1,
        path: `assistant-attachments/${staged}`,
        kind: "image",
      })),
      errors: [],
    }));
  });

  it("discards files when the owner changes before the composer's cleanup", async () => {
    let finish!: (data: Uint8Array) => void;
    const { tray: t, discard } = tray({
      bytes: () => new Promise<Uint8Array>((resolve) => (finish = resolve)),
    });
    const close = t.open();
    await t.add([png(1)]);
    set({ owner: { id: "copy-b", userId: "b", legacy: false } });
    finish(new Uint8Array([1]));
    await t.add([png(2)]);
    await settle();
    expect(t.items()).toEqual([]);
    expect(t.take()).toBeNull();
    expect(agentApi.stageAttachments).not.toHaveBeenCalled();
    close();
    expect(discard.mock.calls).toEqual([[png(1)], [png(2)]]);
  });

  it("cannot take staged files or report late errors from the previous sign-in", async () => {
    const { tray: t, discard } = tray();
    const close = t.open();
    await t.add([png(1)]);
    await settle();
    expect(t.items()[0]?.staged).toBeDefined();
    let reject!: (error: Error) => void;
    agentApi.stageAttachments.mockImplementationOnce(
      () => new Promise((_, fail) => (reject = fail)),
    );
    await t.add([png(2)]);
    await settle();
    set({ owner: null });
    set({ owner: { id: "copy-a", userId: "a", legacy: false } });
    reject(new Error("Private filename"));
    await settle();
    expect(t.take()).toBeNull();
    expect(notice).not.toHaveBeenCalled();
    close();
    expect(discard.mock.calls).toEqual([[png(1)], [png(2)]]);
  });

  it("never holds more than ten, with two pastes in one batch at nine", async () => {
    const { tray: t, discard } = tray();
    void t.add(Array.from({ length: 9 }, (_, i) => png(i)));
    expect(t.items()).toHaveLength(9);
    void t.add([png(9)]);
    void t.add([png(10)]);
    expect(t.items()).toHaveLength(MAX_ATTACHMENTS);
    expect(notice).toHaveBeenCalledWith(
      expect.objectContaining({ title: "You can attach up to 10 files per message." }),
    );
    expect(discard).toHaveBeenCalledWith(png(10));
    await settle();
    expect(t.take()?.staged).toHaveLength(MAX_ATTACHMENTS);
  });

  it("sends each with its staged id and thumbnail, then discards the files", async () => {
    const { tray: t, discard } = tray();
    void t.add([png(1)]);
    await settle();
    expect(discard).not.toHaveBeenCalled();
    expect(t.take()?.sent).toEqual([
      {
        id: "id-1",
        name: "Pasted image.png",
        kind: "image",
        size: 1,
        thumb: "data:image/jpeg;base64,AAA",
      },
    ]);
    expect(t.items()).toEqual([]);
    expect(discard).toHaveBeenCalledWith(png(1));
  });

  it("discards a file that fails to stage, one removed, and what's left when the composer goes", async () => {
    const { tray: t, discard } = tray({
      bytes: async (file) => {
        if (file.uri.endsWith("/1.png")) throw new Error("Couldn't read it.");
        return new Uint8Array([1]);
      },
    });
    void t.add([png(1), png(2), png(3)]);
    await settle();
    expect(notice).toHaveBeenCalledWith(expect.objectContaining({ title: "Couldn't read it." }));
    expect(discard.mock.calls).toEqual([[png(1)]]);
    t.remove(t.items()[0]!.key);
    expect(discard.mock.calls).toEqual([[png(1)], [png(2)]]);
    t.dispose();
    expect(discard.mock.calls).toEqual([[png(1)], [png(2)], [png(3)]]);
    expect(t.items()).toEqual([]);
  });

  it("keeps what's still staging when asked to take it", async () => {
    const { tray: t, discard } = tray();
    void t.add([png(1)]);
    expect(t.take()).toBeNull();
    expect(t.items()).toHaveLength(1);
    expect(discard).not.toHaveBeenCalled();
    await settle();
    expect(t.take()?.staged).toHaveLength(1);
  });

  it("discards what's added once the composer has gone, staging nothing", async () => {
    const { tray: t, discard } = tray();
    t.dispose();
    await t.add([png(1), png(2)]);
    expect(t.items()).toEqual([]);
    expect(discard.mock.calls).toEqual([[png(1)], [png(2)]]);
    expect(agentApi.stageAttachments).not.toHaveBeenCalled();
  });

  it("discards a file it refuses", () => {
    const { tray: t, discard } = tray();
    const empty = { ...png(1), size: 0 };
    void t.add([empty]);
    expect(t.items()).toEqual([]);
    expect(discard).toHaveBeenCalledWith(empty);
  });

  it("does not stage after dispose or notify an error after remove during an in-flight read", async () => {
    let finishRead!: (bytes: Uint8Array) => void;
    let failRead!: (error: Error) => void;
    const discard = vi.fn();
    const t1 = attachmentTray(() => ({
      bytes: () => new Promise<Uint8Array>((resolve) => (finishRead = resolve)),
      discard,
    }));
    void t1.add([png(1)]);
    t1.dispose();
    finishRead(new Uint8Array([1]));
    await Promise.resolve();
    await Promise.resolve();
    expect(agentApi.stageAttachments).not.toHaveBeenCalled();

    notice.mockClear();
    const { tray: t2 } = tray({
      bytes: () => new Promise<Uint8Array>((_resolve, reject) => (failRead = reject)),
    });
    void t2.add([png(2)]);
    const key = t2.items()[0]!.key;
    t2.remove(key);
    failRead(new Error("Read failed"));
    await settle();
    expect(notice).not.toHaveBeenCalled();
  });
});

describe("sentImageSource", () => {
  const sent = { id: "id-1", name: "a.png", kind: "image" as const, size: 1, thumb: "data:thumb" };

  it("shows the copy this device staged, whole", async () => {
    agentApi.stagedAttachmentUri.mockResolvedValueOnce({ uri: "file:///docs/a.png" });
    await expect(sentImageSource(sent)).resolves.toBe("file:///docs/a.png");
    expect(agentApi.stagedAttachmentUri).toHaveBeenCalledWith("id-1", "a.png");
  });

  it("shows the thumbnail on another device, once the copy's gone, or when asking fails", async () => {
    agentApi.stagedAttachmentUri.mockResolvedValueOnce({ uri: null });
    await expect(sentImageSource(sent)).resolves.toBe("data:thumb");
    agentApi.stagedAttachmentUri.mockRejectedValueOnce(new Error("No handler"));
    await expect(sentImageSource(sent)).resolves.toBe("data:thumb");
    agentApi.stagedAttachmentUri.mockClear();
    await expect(sentImageSource({ ...sent, id: undefined })).resolves.toBe("data:thumb");
    expect(agentApi.stagedAttachmentUri).not.toHaveBeenCalled();
  });
});
