import {
  buildSupportIssue,
  SUPPORT_PLATFORMS,
  type SupportDiagnostics,
  type SupportDraft,
  type SupportReport,
  type SupportSession,
} from "@otter/shared/support";

export type Platform = keyof typeof SUPPORT_PLATFORMS;
type Description = Required<SupportReport>;

type Investigation = {
  session: SupportSession;
  base: SupportDraft;
  seen: SupportDraft | null;
  pending: SupportDraft | null;
  waiting: boolean;
  error: string | null;
};

export type Review = {
  body: string;
  kind: SupportDraft["kind"];
  diagnostics: SupportDiagnostics | null;
  investigation: Investigation | null;
};

export type ReportForm = {
  hostPlatform: Platform;
  report: Description;
  includeDiagnostics: boolean;
  screenshot: File | null;
  review: Review | null;
};

export function newReport(platform: Platform): ReportForm {
  return {
    hostPlatform: platform,
    report: { kind: "bug", platform, title: "", happened: "", expected: "", steps: "" },
    screenshot: null,
    includeDiagnostics: true,
    review: null,
  };
}

export function changeReport(form: ReportForm, patch: Partial<Description>): ReportForm {
  const report = { ...form.report, ...patch };
  const includeDiagnostics =
    report.kind !== form.report.kind || report.platform !== form.report.platform
      ? report.kind === "bug" && report.platform === form.hostPlatform
      : form.includeDiagnostics;
  return { ...form, report, includeDiagnostics };
}

export function selectedDiagnostics(form: ReportForm, snapshot: SupportDiagnostics | null) {
  if (form.review) return form.review.diagnostics;
  return form.includeDiagnostics && form.report.platform === form.hostPlatform ? snapshot : null;
}

export function prepareReport(form: ReportForm, snapshot: SupportDiagnostics | null) {
  const { report, review } = form;
  const diagnostics = selectedDiagnostics(form, snapshot);
  const title =
    report.title.trim() ||
    report.happened.trim().split(/\r?\n/, 1)[0]?.slice(0, 120) ||
    "Otter problem";
  const body =
    review?.body ??
    buildSupportIssue(report, diagnostics) +
      (form.screenshot
        ? "\n\n### Screenshot\nA screenshot was selected. Attach it on GitHub when submitting this report."
        : "");
  return { report: { ...report, title }, body, diagnostics };
}

export function reviewReport(form: ReportForm, snapshot: SupportDiagnostics | null): ReportForm {
  if (form.review) return form;
  const { report, body, diagnostics } = prepareReport(form, snapshot);
  return { ...form, report, review: { kind: "issue", body, diagnostics, investigation: null } };
}

export function investigate(
  session: SupportSession,
  platform: Platform,
  screenshot: File | null = null,
): ReportForm {
  const report = { ...newReport(platform).report, ...session.report };
  const diagnostics = report.platform === platform ? session.diagnostics : null;
  return {
    hostPlatform: platform,
    report,
    includeDiagnostics: !!diagnostics,
    screenshot,
    review: {
      body: session.body,
      kind: "issue",
      diagnostics,
      investigation: {
        session,
        base: { title: report.title, body: session.body, kind: "issue" },
        seen: null,
        pending: null,
        waiting: true,
        error: null,
      },
    },
  };
}

export function detachInvestigation(form: ReportForm): ReportForm {
  if (!form.review) return form;
  return { ...form, review: { ...form.review, kind: "issue", investigation: null } };
}

export function canContinue(form: ReportForm): boolean {
  const { report, review, screenshot } = form;
  if (!review)
    return (
      !!screenshot ||
      [report.title, report.happened, report.expected, report.steps].some((value) => value.trim())
    );
  return (
    !!report.title.trim() &&
    !!review.body.trim() &&
    !review.investigation?.waiting &&
    !review.investigation?.pending
  );
}

export function applyDraft(form: ReportForm, draft: SupportDraft): ReportForm {
  const { review } = form;
  if (!review) return form;
  const owner = review.investigation;
  return {
    ...form,
    report: { ...form.report, title: draft.title },
    review: {
      ...review,
      body: draft.body,
      kind: draft.kind,
      investigation: owner && {
        ...owner,
        base: draft === owner.seen ? draft : owner.base,
        waiting: false,
        pending: null,
        error: null,
      },
    },
  };
}

export function keepEdits(form: ReportForm): ReportForm {
  const { review } = form;
  if (!review?.investigation) return form;
  return {
    ...form,
    review: {
      ...review,
      investigation: { ...review.investigation, pending: null, waiting: false },
    },
  };
}

export function receivedDraft(
  form: ReportForm,
  session: SupportSession,
  result: SupportDraft | Error | null,
): ReportForm {
  const review = form.review;
  const owner = review?.investigation;
  // A read may finish after a replacement session or an import. Compare with the live editor.
  if (!review || !owner || owner.session !== session) return form;
  const error = result instanceof Error ? result.message : null;
  const { seen, base } = owner;
  if (
    !result ||
    result instanceof Error ||
    (seen && seen.kind === result.kind && seen.title === result.title && seen.body === result.body)
  )
    return owner.error === error
      ? form
      : { ...form, review: { ...review, investigation: { ...owner, error } } };

  const investigation = { ...owner, seen: result, error: null };
  if (form.report.title === base.title && review.body === base.body && review.kind === base.kind)
    return applyDraft({ ...form, review: { ...review, investigation } }, result);
  return { ...form, review: { ...review, investigation: { ...investigation, pending: result } } };
}
