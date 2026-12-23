import { testPort } from "@otter/client/testing";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  attachmentSignature,
  autosaveDelayMs,
  loadMessageAttachments,
  totalAttachmentBytes,
} from "./compose-attachments.ts";

const attachments = Array.from({ length: 7 }, (_, index) => ({
  id: String(index),
  filename: "image.png",
  mimeType: "image/png",
}));

afterEach(() => vi.unstubAllGlobals());

it("reads attachments with bounded concurrency while retaining source order and identity", async () => {
  let active = 0;
  let peak = 0;
  const invoke = vi.fn(async (_: string, { attachmentId }: { attachmentId: string }) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setTimeout(resolve, attachmentId === "0" ? 15 : 1));
    active--;
    return { base64: attachmentId, size: 2 };
  });
  vi.stubGlobal("desktopBridge", { rpc: testPort(invoke) });
  const result = await loadMessageAttachments("account", "message", attachments);
  expect(peak).toBe(3);
  expect(result.map(({ key, base64 }) => [key, base64])).toEqual(
    attachments.map(({ id }) => [id, id]),
  );
  expect(invoke).toHaveBeenCalledWith("gmail:getAttachmentData", {
    accountId: "account",
    messageId: "message",
    attachmentId: "4",
  });
});

it("never adopts a partial draft if a read fails", async () => {
  const invoke = vi.fn(async () => {
    throw new Error("Offline");
  });
  vi.stubGlobal("desktopBridge", { rpc: testPort(invoke) });
  await expect(loadMessageAttachments("a", "m", attachments)).rejects.toThrow("Offline");
  expect(invoke.mock.calls.length).toBeLessThanOrEqual(3);
});

it("stops scheduling reads after a conversation closes", async () => {
  const abort = new AbortController();
  const invoke = vi.fn(async () => {
    abort.abort();
    return { base64: "", size: 0 };
  });
  vi.stubGlobal("desktopBridge", { rpc: testPort(invoke) });
  await expect(loadMessageAttachments("a", "m", attachments, abort.signal)).rejects.toThrow();
  expect(invoke.mock.calls.length).toBeLessThanOrEqual(3);
});

it("counts base64 padding and distinguishes same-name, same-size replacements", () => {
  const file = { key: "one", name: "example.txt", base64: "YQ==", size: 0, mimeType: "text/plain" };
  expect(totalAttachmentBytes([file, { ...file, base64: "YWE=" }])).toBe(3);
  expect(autosaveDelayMs([file])).toBe(1_500);
  expect(autosaveDelayMs([{ ...file, size: 1024 * 1024 + 1 }])).toBe(5_000);
  expect(attachmentSignature([file])).not.toBe(attachmentSignature([{ ...file, key: "two" }]));
  expect(attachmentSignature([file])).not.toContain("YQ==");
});
