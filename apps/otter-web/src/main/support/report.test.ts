import type { SupportDiagnostics, SupportDraft, SupportSession } from "@otter/shared/support";
import { describe, expect, it } from "vite-plus/test";
import {
  applyDraft,
  canContinue,
  changeReport,
  detachInvestigation,
  investigate,
  keepEdits,
  newReport,
  prepareReport,
  receivedDraft,
  reviewReport,
  selectedDiagnostics,
} from "./report";

const diagnostics: SupportDiagnostics = {
  schemaVersion: 1,
  generatedAt: "2026-03-08T12:00:00Z",
  version: "1.2.3",
  platform: "desktop",
  environment: "local fixture",
  syncIntervalSeconds: null,
  reportId: "earlier",
  mailboxes: [],
  errors: [],
  unavailable: [],
};
const newer: SupportDiagnostics = { ...diagnostics, reportId: "later" };
const bug = changeReport(newReport("mac"), { happened: "  Cannot open an event.\nSecond line." });
const session: SupportSession = {
  id: "local-session",
  agent: "codex",
  report: { ...bug.report, title: "My event" },
  body: "Original description",
  diagnostics,
  hasScreenshot: false,
};
const draft: SupportDraft = { title: "Agent draft", body: "Updated description", kind: "issue" };

describe("feedback and diagnostics", () => {
  it("uses the first line for the title and keeps the separate diagnostics file paired with the reviewed body", () => {
    const preview = reviewReport(bug, diagnostics);
    expect(preview.report.title).toBe("Cannot open an event.");
    expect(preview.review?.body).toContain("Error report id: earlier");
    expect(selectedDiagnostics(preview, newer)).toBe(diagnostics);
    expect(prepareReport(preview, newer).diagnostics).toBe(diagnostics);
    expect(prepareReport(preview, newer).body).not.toContain("later");
  });

  it("never adds a new diagnostics snapshot to a review initially made without one", () => {
    const unavailable = reviewReport(bug, null);
    expect(selectedDiagnostics(unavailable, newer)).toBeNull();
    const optedOut = changeReport(
      { ...bug, includeDiagnostics: false },
      { happened: "Still happening" },
    );
    expect(prepareReport(optedOut, diagnostics).diagnostics).toBeNull();
    expect(reviewReport(optedOut, diagnostics).review?.body).not.toContain("### Diagnostics");
  });

  it("omits local diagnostics for a different platform, even if an old selection was checked", () => {
    const phone = changeReport(bug, { platform: "ios" });
    expect(phone.includeDiagnostics).toBe(false);
    const prepared = prepareReport({ ...phone, includeDiagnostics: true }, diagnostics);
    expect(prepared.body).toContain("iPhone");
    expect(prepared.diagnostics).toBeNull();
    expect(prepared.body).not.toContain("local fixture");
    expect(changeReport(phone, { platform: "mac" }).includeDiagnostics).toBe(true);
  });

  it("makes feature diagnostics opt-in on this device", () => {
    const idea = changeReport(bug, { kind: "feature" });
    expect(prepareReport(idea, diagnostics)).toMatchObject({
      diagnostics: null,
      report: { kind: "feature" },
    });
    expect(prepareReport({ ...idea, includeDiagnostics: true }, diagnostics).diagnostics).toBe(
      diagnostics,
    );
  });

  it("restores old sessions with missing optional fields and retains their attachment when detached", () => {
    const legacy = {
      ...session,
      report: { title: "Old", happened: "Details", expected: "", steps: "" },
    };
    const current = investigate(legacy, "mac");
    expect(current.report).toMatchObject({ kind: "bug", platform: "mac" });
    expect(canContinue(current)).toBe(false);
    const detached = detachInvestigation(current);
    expect(detached.review?.investigation).toBeNull();
    expect(selectedDiagnostics(detached, newer)).toBe(diagnostics);
    expect(canContinue(detached)).toBe(true);
  });

  it("allows a screenshot-only report but requires a complete title and body on review", () => {
    expect(canContinue(newReport("web"))).toBe(false);
    const report = { ...newReport("web"), screenshot: new File(["local"], "demo.png") };
    expect(canContinue(report)).toBe(true);
    const preview = reviewReport(report, null);
    expect(preview.review?.body).toContain("Attach it on GitHub");
    expect(canContinue(preview)).toBe(true);
    expect(canContinue({ ...preview, report: { ...preview.report, title: " " } })).toBe(false);
  });
});

describe("connected agent drafts", () => {
  it("applies fresh drafts when the previous agent text is untouched, including findings", () => {
    const form = receivedDraft(investigate(session, "mac"), session, draft);
    expect(form.report.title).toBe(draft.title);
    expect(form.review?.body).toBe(draft.body);
    expect(canContinue(form)).toBe(true);
    const findings = { ...draft, kind: "findings" as const };
    expect(receivedDraft(form, session, findings).review?.kind).toBe("findings");
  });

  it("offers a late draft after a title edit and respects keeping that edit on repeated reads", () => {
    const edited = changeReport(investigate(session, "mac"), { title: "My changes" });
    const conflict = receivedDraft(edited, session, draft);
    expect(conflict.report.title).toBe("My changes");
    expect(conflict.review?.investigation?.pending).toBe(draft);
    expect(canContinue(conflict)).toBe(false);
    const kept = keepEdits(conflict);
    expect(receivedDraft(kept, session, { ...draft })).toBe(kept);
    expect(canContinue(kept)).toBe(true);
    const accepted = applyDraft(conflict, draft);
    const latest = receivedDraft(accepted, session, { ...draft, body: "Next revision" });
    expect(latest.review?.body).toBe("Next revision");
  });

  it("does not overwrite an imported draft during an outstanding read", () => {
    const imported = applyDraft(investigate(session, "mac"), {
      ...draft,
      body: "Imported manually",
    });
    const next = receivedDraft(imported, session, draft);
    expect(next.review?.body).toBe("Imported manually");
    expect(next.review?.investigation?.pending).toBe(draft);
  });

  it("rejects late successes and failures when the session was replaced or detached", () => {
    const replacement = investigate({ ...session }, "mac");
    expect(receivedDraft(replacement, session, draft)).toBe(replacement);
    expect(receivedDraft(replacement, session, new Error("Old error"))).toBe(replacement);
    const detached = detachInvestigation(investigate(session, "mac"));
    expect(receivedDraft(detached, session, draft)).toBe(detached);
  });

  it("clears a transient draft error without reviving an already handled revision", () => {
    const ready = receivedDraft(investigate(session, "mac"), session, draft);
    const failed = receivedDraft(ready, session, new Error("Incomplete file"));
    expect(failed.review?.investigation?.error).toBe("Incomplete file");
    const retried = receivedDraft(failed, session, draft);
    expect(retried.review?.investigation?.error).toBeNull();
    expect(retried.review?.body).toBe(draft.body);
  });
});
