/* oxlint-disable react/no-array-index-key -- Table rows and columns have stable positions and may contain identical values. */
import { Suspense, lazy, useMemo } from "react";
import { parseDelimited, type DecodedText, type PreviewKind } from "@otter/client/file-preview";
import { ChatMarkdown } from "./markdown";

const PdfViewer = lazy(() => import("@otter/extension-mail/ui/pdf-viewer"));

export type LoadedFile = {
  url: string;
  text: DecodedText | null;
  bytes: Uint8Array;
};

export function PreviewContent({
  kind,
  name,
  mimeType,
  loaded: { url, text, bytes },
  rendered,
  onError,
}: {
  kind: PreviewKind;
  name: string;
  mimeType: string;
  loaded: LoadedFile;
  rendered: boolean;
  onError: (message: string) => void;
}) {
  if (kind === "pdf")
    return (
      <Suspense fallback={<div className="flex-1" />}>
        <PdfViewer data={bytes} name={name} />
      </Suspense>
    );
  if (kind === "image")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        <img
          src={url}
          alt={name}
          className="max-h-full max-w-full object-contain"
          onError={() => onError("Could not show this image.")}
        />
      </div>
    );
  if (kind === "video")
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center bg-black">
        <video
          controls
          autoPlay
          playsInline
          src={url}
          aria-label={name}
          className="max-h-full max-w-full"
          onError={() => onError("Could not play this video.")}
        />
      </div>
    );
  if (kind === "audio")
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <audio
          controls
          autoPlay
          src={url}
          aria-label={name}
          className="w-full max-w-md"
          onError={() => onError("Could not play this audio.")}
        />
      </div>
    );
  if (kind === "html" && rendered)
    return (
      <iframe src={url} title={name} sandbox="" className="min-h-0 flex-1 border-0 bg-white" />
    );
  if (!text)
    return (
      <p className="flex flex-1 items-center justify-center px-6 text-sm text-muted-foreground">
        This file is not UTF-8 text.
      </p>
    );
  return (
    <TextContent
      kind={rendered ? kind : "text"}
      name={name}
      text={text.text}
      delimiter={mimeType === "text/csv" ? "," : "\t"}
    />
  );
}

function TextContent({
  kind,
  ...table
}: {
  kind: PreviewKind;
  name: string;
  text: string;
  delimiter: "," | "\t";
}) {
  if (kind === "table") return <DelimitedTable {...table} />;
  if (kind === "markdown")
    return (
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-6 py-5">
          <ChatMarkdown text={table.text} />
        </div>
      </div>
    );
  return (
    <pre className="min-h-0 flex-1 overflow-auto px-5 py-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground select-text">
      {table.text}
    </pre>
  );
}

function DelimitedTable({
  name,
  text,
  delimiter,
}: {
  name: string;
  text: string;
  delimiter: "," | "\t";
}) {
  const table = useMemo(() => parseDelimited(text, delimiter), [text, delimiter]);
  const [header, ...body] = table.rows;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {table.truncated ? (
        <div className="shrink-0 border-b border-border/60 px-4 py-1.5 text-xs text-muted-foreground">
          Showing the first 100 rows and 30 columns. Show the source for the rest.
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="min-w-full border-separate border-spacing-0 text-xs" aria-label={name}>
          {header ? (
            <thead className="sticky top-0 z-10">
              <tr>
                {header.map((cell, column) => (
                  <th
                    key={column}
                    scope="col"
                    className="max-w-80 border-b border-border bg-secondary px-3 py-1.5 text-left align-bottom font-medium whitespace-pre-wrap break-words"
                  >
                    {cell}
                  </th>
                ))}
              </tr>
            </thead>
          ) : null}
          <tbody>
            {body.map((row, index) => (
              <tr key={index} className="even:bg-foreground/[0.03]">
                {row.map((cell, column) => (
                  <td
                    key={column}
                    className="max-w-80 border-b border-border/60 px-3 py-1.5 align-top whitespace-pre-wrap break-words tabular-nums"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
