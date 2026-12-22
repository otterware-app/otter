"use dom";

import type { DOMProps } from "expo/dom";
import { useEffect, useMemo, useRef } from "react";

import { safeHtml } from "./safe-html.ts";

export default function HTMLBody({
  html,
  colors,
  light,
  inlineImages,
  onLink,
  onSelection,
}: {
  html: string;
  colors: { foreground: string; link: string; border: string };
  light: boolean;
  inlineImages: Record<string, string>;
  onLink: (href: string) => Promise<void>;
  onSelection?: (text: string) => Promise<void>;
  dom?: DOMProps;
}) {
  const body = useRef<HTMLDivElement>(null);
  const safe = useMemo(() => safeHtml(html, light, inlineImages), [html, inlineImages, light]);

  useEffect(() => {
    if (!onSelection) return;
    let timeout: ReturnType<typeof setTimeout>;
    const readSelection = () => {
      clearTimeout(timeout);
      timeout = setTimeout(() => {
        const selection = globalThis.getSelection();
        const text = body.current?.contains(selection?.anchorNode ?? null)
          ? (selection?.toString() ?? "")
          : "";
        void onSelection(text.slice(0, 4000));
      }, 100);
    };
    globalThis.document.addEventListener("selectionchange", readSelection);
    return () => {
      clearTimeout(timeout);
      globalThis.document.removeEventListener("selectionchange", readSelection);
    };
  }, [onSelection]);

  return (
    <>
      <style>{`
        html, body { margin: 0; padding: 0; color-scheme: ${light ? "light" : "dark"}; }
        .mail { font: -apple-system-body; color: ${colors.foreground}; overflow-wrap: anywhere; overflow-x: auto; }
        .mail a { color: ${colors.link}; }
        .mail * { box-sizing: border-box; }
        .mail *:not(table) { max-width: 100% !important; }
        .mail table { min-width: 0 !important; }
        .mail img { height: auto; }
        .mail pre { white-space: pre-wrap; }
        .mail blockquote { margin: 0 0 0 4px; padding-left: 12px; border-left: 2px solid ${colors.border}; }
      `}</style>
      <div
        ref={body}
        className="mail"
        dir="auto"
        onClick={(event) => {
          const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
          if (!link) return;
          event.preventDefault();
          void onLink(link.getAttribute("href") ?? "");
        }}
        dangerouslySetInnerHTML={{ __html: safe }}
      />
    </>
  );
}
