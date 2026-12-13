import { useState } from "react";
import { DownloadIcon } from "lucide-react";
import { SUPPORT_PLATFORMS, SUPPORT_TYPES } from "@otter/shared/support";
import { Field } from "@otter/ui/components/field";
import { Button } from "@otter/ui/components/button";
import { Checkbox } from "@otter/ui/components/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@otter/ui/components/select";
import { Textarea } from "@otter/ui/components/textarea";
import type { RefObject } from "react";
import type { SupportDetails } from "./use-support-details";
import { changeReport, type ReportForm } from "./report";

export function DescribeReport({
  form,
  onChange,
  details,
  busy,
  onDownload,
  inputRef,
}: {
  form: ReportForm;
  onChange: (form: ReportForm) => void;
  details: SupportDetails;
  busy: boolean;
  onDownload: () => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const { report, includeDiagnostics, hostPlatform } = form;
  const { kind: feedbackKind, platform: affectedPlatform } = report;
  const { diagnostics, loading } = details;
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset className="flex rounded-lg bg-surface-raised/60 p-1" disabled={busy}>
          <legend className="sr-only">Feedback type</legend>
          {(["bug", "feature"] as const).map((kind) => (
            <label key={kind} className="cursor-pointer">
              <input
                type="radio"
                name="support-feedback-type"
                value={kind}
                checked={feedbackKind === kind}
                className="peer sr-only"
                onChange={() => onChange(changeReport(form, { kind }))}
              />
              <span className="block rounded-md px-3 py-1 text-body text-muted-foreground peer-checked:bg-accent-surface peer-checked:text-foreground peer-focus-visible:ring-2 peer-focus-visible:ring-focus-ring peer-disabled:opacity-64">
                {SUPPORT_TYPES[kind]}
              </span>
            </label>
          ))}
        </fieldset>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>Platform</span>
          <Select
            disabled={busy}
            value={affectedPlatform}
            items={SUPPORT_PLATFORMS}
            onValueChange={(value) => {
              if (!value) return;
              onChange(changeReport(form, { platform: value }));
            }}
          >
            <SelectTrigger variant="pill" aria-label="Affected platform">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(SUPPORT_PLATFORMS).map(([platform, label]) => (
                <SelectItem key={platform} value={platform}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <Field label="Message">
        <Textarea
          ref={inputRef}
          disabled={busy}
          className="max-h-96 min-h-44"
          maxLength={6_000}
          value={report.happened}
          placeholder={
            feedbackKind === "feature"
              ? "What would you like to see? Tell us what it would help you do."
              : "What went wrong? Include what you expected and how to reproduce it, if you can."
          }
          onChange={(event) => onChange(changeReport(form, { happened: event.target.value }))}
        />
      </Field>
      {affectedPlatform === hostPlatform ? (
        <div className="flex items-center justify-between gap-3 text-sm">
          <label className="flex cursor-pointer items-center gap-2">
            <Checkbox
              disabled={busy || !diagnostics}
              checked={includeDiagnostics}
              onCheckedChange={(checked) => onChange({ ...form, includeDiagnostics: checked })}
            />
            Include diagnostics
          </label>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy || !diagnostics}
            aria-expanded={showDiagnostics}
            aria-controls="support-diagnostic-details"
            onClick={() => setShowDiagnostics((current) => !current)}
          >
            {loading
              ? "Collecting…"
              : diagnostics
                ? showDiagnostics
                  ? "Hide"
                  : "View"
                : "Unavailable"}
          </Button>
        </div>
      ) : null}
      {affectedPlatform === hostPlatform && showDiagnostics && diagnostics ? (
        <div
          id="support-diagnostic-details"
          className="rounded-lg bg-surface-raised/60 p-3 text-xs text-muted-foreground"
        >
          <p>
            Otter {diagnostics.version} · {diagnostics.mailboxes.length} anonymous mailboxes ·{" "}
            {diagnostics.errors.length} error summaries
          </p>
          <p className="mt-1">Mail, addresses, credentials, and raw log messages are excluded.</p>
          <Button
            size="xs"
            className="mt-2"
            disabled={busy || !includeDiagnostics}
            onClick={onDownload}
          >
            <DownloadIcon />
            Download diagnostics
          </Button>
        </div>
      ) : null}
    </>
  );
}
