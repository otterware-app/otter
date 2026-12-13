import type { SupportDraft, SupportSession } from "@otter/shared/support";
import { MAX_SUPPORT_BODY } from "@otter/shared/support";
import * as Effect from "effect/Effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { launchInvestigation, pollDraft } from "./investigation";
import { readDraftFile, screenshotError } from "./report-files";
import { changeReport, newReport } from "./report";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("@otter/client/bridge", () => ({ ipc }));
afterEach(() => {
  ipc.mockReset();
});

const form = changeReport(newReport("mac"), { happened: "Local test", title: "Fixture" });
const session: SupportSession = {
  id: "local-only",
  agent: "claude",
  report: form.report,
  body: "Initial body",
  diagnostics: null,
  hasScreenshot: false,
};

function blockedRead<T>() {
  let begin!: () => void;
  let finish!: (value: T) => void;
  const started = new Promise<void>((resolve) => {
    begin = resolve;
  });
  const pending = new Promise<T>((resolve) => {
    finish = resolve;
  });
  return {
    started,
    finish,
    read: () => {
      begin();
      return pending;
    },
  };
}

describe("support operation lifetimes", () => {
  it("interrupts a pending draft read and suppresses the response even when the file arrives later", async () => {
    const read = blockedRead<SupportDraft>();
    ipc.mockImplementationOnce(read.read);
    const receive = vi.fn();
    const owner = new AbortController();
    const poll = pollDraft(session, receive, owner.signal);
    await read.started;
    expect(ipc).toHaveBeenCalledWith("support:readDraft", { id: session.id });
    owner.abort();
    await poll;
    read.finish({ title: "Old report", body: "Old", kind: "issue" });
    await Promise.resolve();
    expect(receive).not.toHaveBeenCalled();
    expect(ipc).toHaveBeenCalledTimes(1);
  });

  it("reports a read failure to the active editor and can stop between polls", async () => {
    const failed = new Error("Cannot read draft");
    ipc.mockRejectedValueOnce(failed);
    const owner = new AbortController();
    const first = blockedRead<SupportDraft | Error | null>();
    const poll = pollDraft(session, first.finish, owner.signal);
    try {
      expect(await first.read()).toBe(failed);
    } finally {
      owner.abort();
      await poll;
    }
  });

  it("never launches an agent for an abandoned screenshot read", async () => {
    const screenshot = new File(["fixture"], "test.png", { type: "image/png" });
    const read = blockedRead<ArrayBuffer>();
    vi.spyOn(screenshot, "arrayBuffer").mockImplementation(read.read);
    const owner = new AbortController();
    const launch = Effect.runPromiseExit(
      launchInvestigation("codex", { ...form, screenshot }, null),
      { signal: owner.signal },
    );
    await read.started;
    owner.abort();
    await launch;
    read.finish(new ArrayBuffer(16));
    await Promise.resolve();
    expect(ipc).not.toHaveBeenCalled();
  });

  it("sends the explicitly selected screenshot only to the mocked launch and leaves it out of the report data", async () => {
    const screenshot = new File(["fixture"], "test.png", { type: "image/png" });
    ipc.mockResolvedValueOnce(session);
    expect(
      await Effect.runPromise(launchInvestigation("claude", { ...form, screenshot }, null)),
    ).toBe(session);
    expect(ipc).toHaveBeenCalledTimes(1);
    expect(ipc).toHaveBeenCalledWith("support:launchAgent", {
      agent: "claude",
      report: form.report,
      diagnostics: null,
      body: expect.stringContaining("### Screenshot"),
      screenshot: { mime: "image/png", bytes: new TextEncoder().encode("fixture") },
    });
  });
});

describe("report attachments", () => {
  it("validates the screenshot format and size before making a preview", () => {
    expect(screenshotError(new File(["x"], "test.png", { type: "image/png" }))).toBeNull();
    expect(screenshotError(new File(["x"], "test.svg", { type: "image/svg+xml" }))).toMatch(/PNG/);
    const large = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "test.jpg", {
      type: "image/jpeg",
    });
    expect(screenshotError(large)).toMatch(/5 MB/);
  });

  it("bounds imports before reading their bytes and preserves findings as a distinct result", async () => {
    const file = new File([new Uint8Array(MAX_SUPPORT_BODY * 4 + 1)], "issue.md");
    const text = vi.spyOn(file, "text");
    await expect(readDraftFile(file)).rejects.toThrow("too large");
    expect(text).not.toHaveBeenCalled();
    const findings = new File(["# Existing fix\nNo new issue."], "findings.md");
    expect(await readDraftFile(findings)).toEqual({
      kind: "findings",
      title: "Existing fix",
      body: "No new issue.",
    });
    await expect(readDraftFile(new File(["No heading"], "issue.md"))).rejects.toThrow("# Title");
  });
});
