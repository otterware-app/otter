import { appApi } from "@otter/otter-web/extension-kit/app-api";
import { useLatest } from "@otter/client/use-latest";
import { type BodyLinkHandler } from "@otter/otter-web/extension-kit/extensions/slots";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EllipsisIcon } from "lucide-react";
import {
  INTERFACE_FONT_SIZE,
  useInterfaceSetting,
} from "@otter/otter-web/extension-kit/theme/interface-settings";
import { splitPlainQuote } from "../client/reply.ts";
import { openLink } from "@otter/extension-browser/ui/store";
import { isModClick } from "@otter/otter-web/extension-kit/keybindings/keys";
import {
  hasPhoneCandidate,
  loadPhoneFinder,
  markPhones,
  usePhoneFinder,
  type FindPhones,
} from "./phone-numbers";
import { usePhoneMenu, type PhoneAt } from "./phone-menu";
import { followFrameWheel } from "@otter/otter-web/extension-kit/history-swipe";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { cn } from "@otter/ui/lib/utils";

import { adaptMessageColors, messageFrameHtml } from "./message-colors";
import { decodeLink, loadFrameImages, type InlineImageSource } from "./message-images";
function useDarkAppearance(): boolean {
  const query = "(prefers-color-scheme: dark)";
  const [dark, setDark] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return dark;
}

const QUOTE_SELECTOR = [
  ".gmail_quote",
  "blockquote[type='cite']",
  ".yahoo_quoted",
  "#appendonsend",
  "div[id^='divRplyFwdMsg']",
  "#mail-editor-reference-message-container",
  ".moz-cite-prefix",
].join(",");

/**
 * Finds the quoted history in a rendered email and returns the elements to
 * hide (outermost only, plus a leading "On … wrote:" line and, for Outlook,
 * everything after its reply marker). Nothing is returned when hiding would
 * leave (almost) no readable text.
 */
function findQuotedHistory(doc: Document): HTMLElement[] {
  const body = doc.body;
  if (!body) return [];
  const found = Array.from(doc.querySelectorAll<HTMLElement>(QUOTE_SELECTOR));
  const outer = found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
  if (outer.length === 0) return [];
  const hidden = new Set<HTMLElement>();
  for (const el of outer) {
    hidden.add(el);
    const prev = el.previousElementSibling as HTMLElement | null;
    const prevText = prev?.textContent?.trim() ?? "";
    if (prev && prevText.length < 300 && /wrote:$/i.test(prevText)) hidden.add(prev);
    if (el.id === "appendonsend" || el.id.startsWith("divRplyFwdMsg")) {
      let next = el.nextElementSibling as HTMLElement | null;
      while (next) {
        hidden.add(next);
        next = next.nextElementSibling as HTMLElement | null;
      }
    }
  }
  const quoted = Array.from(hidden).reduce((n, el) => n + (el.textContent?.trim().length ?? 0), 0);
  const total = body.textContent?.trim().length ?? 0;
  return total - quoted >= 20 ? Array.from(hidden) : [];
}

function QuoteToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <HintTooltip label={open ? "Hide quoted text" : "Show quoted text"}>
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? "Hide quoted text" : "Show quoted text"}
        onClick={onToggle}
        className="mt-2 inline-flex h-5 cursor-pointer items-center rounded-pill bg-accent-surface px-2 text-muted-foreground outline-none hover:bg-input hover:text-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
      >
        <EllipsisIcon className="size-4" />
      </button>
    </HintTooltip>
  );
}

function HtmlBody({
  html,
  inlineImages,
  onQuoteText,
  bodyLinks,
}: {
  html: string;
  inlineImages?: InlineImageSource;
  onQuoteText?: (text: string) => void;
  bodyLinks?: BodyLinkHandler[];
}) {
  // Quoted history is hidden inside the frame; the toggle lives outside it
  // (WKWebView doesn't reliably deliver clicks from the sandboxed frame).
  const quotedRef = useRef<HTMLElement[]>([]);
  const [hasQuote, setHasQuote] = useState(false);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const refitRef = useRef<() => void>(() => {});
  const toggleQuote = () => {
    const show = !quoteOpen;
    for (const el of quotedRef.current) {
      el.style.display = show ? (el.dataset.otterDisplay ?? "") : "none";
    }
    setQuoteOpen(show);
    requestAnimationFrame(() => refitRef.current());
  };
  const frameRef = useRef<HTMLIFrameElement>(null);
  const quoteRef = useLatest(onQuoteText);
  const inlineRef = useLatest(inlineImages);
  const linksRef = useLatest(bodyLinks ?? []);
  const { openPhoneMenu, phoneMenu } = usePhoneMenu();
  const dark = useDarkAppearance();
  const bodyFontSize = (15 * useInterfaceSetting(INTERFACE_FONT_SIZE)) / 16;
  useEffect(() => {
    const iframe = frameRef.current;
    if (!iframe) return;
    let ro: ResizeObserver | null = null;
    let wired: Document | null = null;
    let wiring: AbortController | undefined;
    let stopped = false;

    let lastHeight = 0;
    let bodyMarginBottom = 0;
    let fitRaf = 0;
    const fitNow = () => {
      fitRaf = 0;
      const doc = iframe.contentDocument;
      const body = doc?.body;
      if (!doc || !body) return;
      // Not the document's scrollHeight: that's never less than the frame, so the frame could
      // grow (laid out narrower, quoted text shown) but never shrink back. The root's box holds
      // the margins; the body's scrollHeight what overflows it (a template's `height: 100%`).
      const h = Math.ceil(
        Math.max(
          doc.documentElement.offsetHeight,
          body.offsetTop + body.scrollHeight + bodyMarginBottom,
        ),
      );
      if (h <= 0) return;
      if (h !== lastHeight) {
        lastHeight = h;
        iframe.style.height = h + "px";
      }
    };
    const fit = () => {
      if (stopped || fitRaf) return;
      fitRaf = requestAnimationFrame(fitNow);
    };

    // The load event waits on all remote images. Fit the frame as soon as srcdoc parses.
    const wire = () => {
      const doc = iframe.contentDocument;
      if (!doc?.body || doc === wired) return;
      wiring?.abort();
      wiring = new AbortController();
      const { signal } = wiring;
      wired = doc;
      bodyMarginBottom = parseFloat(getComputedStyle(doc.body).marginBottom) || 0;
      ro?.disconnect();
      ro = new ResizeObserver(fit);
      ro.observe(doc.body);
      adaptMessageColors(doc, dark);
      const quoted = findQuotedHistory(doc);
      quotedRef.current = quoted;
      for (const el of quoted) {
        el.dataset.otterDisplay = el.style.display;
        el.style.display = "none";
      }
      setHasQuote(quoted.length > 0);
      setQuoteOpen(false);
      refitRef.current = fit;
      followFrameWheel(iframe, doc);
      loadFrameImages(doc, inlineRef.current, fit, signal);
      // Links an extension answers in place (Google Calendar's Yes / No /
      // Maybe) become in-page anchors (#otter-ext:<id>:<answer>), caught by
      // click or, when the sandbox swallows the click, by the frame's hashchange.
      const links = linksRef.current;
      const openLinkAnswer = (hash: string): boolean => {
        const m = hash.match(/^#otter-ext:([a-z0-9-]+):([\w-]+)$/);
        const handler = m && linksRef.current.find((l) => l.id === m[1]);
        if (!m || !handler) return false;
        handler.open(m[2]!);
        return true;
      };
      if (links.length > 0) {
        doc.querySelectorAll<HTMLAnchorElement>("a[href]").forEach((a) => {
          for (const link of links) {
            const answer = link.answer(a.href);
            if (answer) {
              a.setAttribute("href", `#otter-ext:${link.id}:${answer}`);
              break;
            }
          }
        });
        iframe.contentWindow?.addEventListener(
          "hashchange",
          () => {
            if (!openLinkAnswer(iframe.contentWindow?.location.hash ?? "")) return;
            iframe.contentWindow?.history.replaceState(null, "", " ");
          },
          { signal },
        );
      }
      if (hasPhoneCandidate(doc.body.textContent ?? "")) {
        const markLater = () => {
          if (stopped || wired !== doc) return;
          void loadPhoneFinder().then((find) => {
            if (!stopped && wired === doc) markPhones(doc, find);
          });
        };
        if ("requestIdleCallback" in window) {
          window.requestIdleCallback(markLater, { timeout: 500 });
        } else {
          setTimeout(markLater, 100);
        }
      }
      doc.addEventListener(
        "click",
        (e) => {
          const target = e.target as Element | null;
          const phone = target?.closest?.<HTMLElement>("[data-otter-phone], a[href^='tel:' i]");
          if (phone) {
            e.preventDefault();
            const frame = iframe.getBoundingClientRect();
            const linked = decodeLink(phone.getAttribute("href")?.slice(4) ?? "");
            openPhoneMenu({
              number: phone.dataset.otterPhone ?? linked,
              text: phone.dataset.otterPhone ? (phone.textContent ?? "") : linked,
              x: frame.left + e.clientX,
              y: frame.top + e.clientY,
            });
            return;
          }
          const anchor = target?.closest?.("a");
          if (!anchor) return;
          const raw = anchor.getAttribute("href") ?? "";
          if (raw.startsWith("#otter-ext:") && openLinkAnswer(raw)) {
            e.preventDefault();
            return;
          }
          if (raw.startsWith("#")) return;
          const url = anchor.href;
          if (/^(https?|mailto):/i.test(url)) {
            e.preventDefault();
            if (/^mailto:/i.test(url)) void appApi.openExternal(url).catch(() => {});
            else openLink(url, { flip: isModClick(e) });
          }
        },
        { signal },
      );
      // The click handler above is the fast path, but WKWebView doesn't reliably
      // deliver clicks from a sandboxed iframe to this parent-attached listener
      // (same limitation as `mouseup`, below). `target="_blank"` links then just
      // request a popup the sandbox blocks — nothing navigates, so the host's
      // navigation layer (which already opens plain external links) never sees
      // them. Force every link to navigate in-frame instead so that path fires.
      doc.querySelectorAll("base[target]").forEach((b) => b.removeAttribute("target"));
      doc.querySelectorAll("a[target]").forEach((a) => a.setAttribute("target", "_self"));
      doc.addEventListener(
        "keydown",
        (e) => {
          const target = e.target as Element | null;
          if (target?.closest?.("input, textarea, select, [contenteditable]")) return;
          const forwarded = new KeyboardEvent("keydown", {
            key: e.key,
            code: e.code,
            metaKey: e.metaKey,
            ctrlKey: e.ctrlKey,
            altKey: e.altKey,
            shiftKey: e.shiftKey,
            repeat: e.repeat,
            isComposing: e.isComposing,
            bubbles: true,
            cancelable: true,
          });
          if (!iframe.dispatchEvent(forwarded)) e.preventDefault();
        },
        { signal },
      );
      if (quoteRef.current) {
        // WKWebView doesn't reliably deliver `mouseup` from a sandboxed iframe
        // to a parent-attached listener, but `selectionchange` on its document
        // does — report the (final) non-empty selection.
        const report = () => {
          const text = doc.getSelection()?.toString().trim() ?? "";
          if (text) quoteRef.current?.(text);
        };
        doc.addEventListener("mouseup", report, { signal });
        doc.addEventListener("selectionchange", report, { signal });
      }
      fitNow();
    };

    // srcdoc parsing is async with no event we can subscribe to before the
    // document exists, so spin on frames until it shows up (1–2 frames)…
    let spinRaf = 0;
    const spin = () => {
      if (stopped) return;
      wire();
      if (!wired) spinRaf = requestAnimationFrame(spin);
    };
    spinRaf = requestAnimationFrame(spin);

    // One short fallback fit for late-loading web fonts or inline layout shifts;
    // ResizeObserver and image `load` events handle everything after that.
    const lateFit = setTimeout(() => {
      if (stopped) return;
      wire();
      fit();
    }, 300);

    const onLoad = () => {
      wire();
      fit();
    };
    iframe.addEventListener("load", onLoad);

    return () => {
      stopped = true;
      wiring?.abort();
      cancelAnimationFrame(spinRaf);
      if (fitRaf) cancelAnimationFrame(fitRaf);
      clearTimeout(lateFit);
      ro?.disconnect();
      iframe.removeEventListener("load", onLoad);
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new srcDoc or frame key replaces the document and its listeners.
  }, [html, dark, bodyFontSize, inlineRef, linksRef, quoteRef, openPhoneMenu]);

  return (
    <div>
      <iframe
        key={`${dark ? "dark" : "light"}-${bodyFontSize}`}
        ref={frameRef}
        sandbox="allow-same-origin"
        srcDoc={messageFrameHtml(html, dark, bodyFontSize)}
        // Matching the embedder's scheme keeps a dark frame transparent
        // instead of getting an opaque canvas painted behind it.
        style={{ colorScheme: dark ? "dark" : "light" }}
        className={cn("w-full rounded-lg", dark ? "bg-transparent" : "bg-white")}
        title="Message body"
      />
      {hasQuote ? <QuoteToggle open={quoteOpen} onToggle={toggleQuote} /> : null}
      {phoneMenu}
    </div>
  );
}

const URL_RE = /\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]}'*]/g;

type PlainPhones = { find: FindPhones | null; open: (at: PhoneAt) => void };

function WithPhones({ text, phones }: { text: string; phones: PlainPhones }) {
  const matches = phones.find?.(text) ?? [];
  if (matches.length === 0) return text;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of matches) {
    parts.push(text.slice(last, match.start));
    parts.push(
      <span
        key={match.start}
        role="button"
        tabIndex={-1}
        onClick={(e) =>
          phones.open({ number: match.number, text: match.text, x: e.clientX, y: e.clientY })
        }
        className="-mx-0.5 cursor-pointer rounded px-0.5 underline decoration-foreground/40 decoration-dotted underline-offset-[3px] hover:bg-foreground/10"
      >
        {match.text}
      </span>,
    );
    last = match.end;
  }
  parts.push(text.slice(last));
  return parts;
}

function Linkified({ text, phones }: { text: string; phones: PlainPhones }) {
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const url = match[0];
    parts.push(
      <WithPhones key={`t${last}`} text={text.slice(last, match.index)} phones={phones} />,
    );
    parts.push(
      <a
        key={match.index}
        href={url}
        onClick={(e) => {
          e.preventDefault();
          openLink(url, { flip: isModClick(e) });
        }}
        className="text-primary underline underline-offset-2 hover:opacity-80"
      >
        {url}
      </a>,
    );
    last = match.index + url.length;
  }
  parts.push(<WithPhones key={`t${last}`} text={text.slice(last)} phones={phones} />);
  return parts;
}

function PlainBody({ text }: { text: string }) {
  const [main, quote] = splitPlainQuote(text);
  const [open, setOpen] = useState(false);
  const { openPhoneMenu, phoneMenu } = usePhoneMenu();
  const find = usePhoneFinder();
  const phones = { find, open: openPhoneMenu };
  return (
    <div>
      <pre className="whitespace-pre-wrap font-reading text-pretty text-sm leading-6 text-foreground/90 [overflow-wrap:anywhere]">
        <Linkified text={main} phones={phones} />
      </pre>
      {quote ? <QuoteToggle open={open} onToggle={() => setOpen((o) => !o)} /> : null}
      {quote && open ? (
        <pre className="mt-2 whitespace-pre-wrap border-l-2 border-border pl-3 font-reading text-pretty text-sm leading-6 text-muted-foreground [overflow-wrap:anywhere]">
          <Linkified text={quote} phones={phones} />
        </pre>
      ) : null}
      {phoneMenu}
    </div>
  );
}

/** Nothing to read: an invitation or an answer to one, whose body is empty markup. */
function isBlankHtml(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, "text/html");
  return (
    !doc.body.textContent?.replace(/[\s\u00a0\u200b\ufeff]/g, "") &&
    !doc.body.querySelector("img, svg, video, picture, canvas, iframe, object, embed")
  );
}

export function MessageBody({
  bodyHtml,
  bodyText,
  inlineImages,
  onQuoteText,
  bodyLinks,
  quietWhenEmpty,
}: {
  bodyLinks?: BodyLinkHandler[];
  bodyHtml: string | null;
  bodyText: string | null;
  inlineImages?: InlineImageSource;
  onQuoteText?: (text: string) => void;
  /** Something else shows (an attachment, a card): an empty body draws nothing. */
  quietWhenEmpty?: boolean;
}) {
  const blank = useMemo(() => (bodyHtml ? isBlankHtml(bodyHtml) : true), [bodyHtml]);
  if (bodyHtml && !(blank && quietWhenEmpty)) {
    return (
      <HtmlBody
        html={bodyHtml}
        inlineImages={inlineImages}
        onQuoteText={onQuoteText}
        bodyLinks={bodyLinks}
      />
    );
  }
  if (bodyText?.trim()) {
    return <PlainBody text={bodyText} />;
  }
  if (quietWhenEmpty) return null;
  return <span className="text-sm text-muted-foreground">(No message body)</span>;
}
