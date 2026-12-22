import { isImageSource, tableWidthLimit } from "./message-parts.ts";

const tags = new Set(
  "a abbr b blockquote br caption center code dd del div dl dt em h1 h2 h3 h4 h5 h6 hr i img ins li ol p pre s small span strong sub sup table tbody td th thead tr u ul".split(
    " ",
  ),
);
const removed = new Set([
  "script",
  "style",
  "head",
  "iframe",
  "object",
  "template",
  "svg",
  "math",
  "form",
]);
const attributes = [
  "align",
  "alt",
  "cellpadding",
  "cellspacing",
  "colspan",
  "dir",
  "height",
  "rowspan",
  "title",
  "width",
];
const layoutStyles = new Set([
  "display",
  "width",
  "height",
  "min-width",
  "max-width",
  "max-height",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "border",
  "border-width",
  "border-style",
  "border-radius",
  "border-collapse",
  "font-size",
  "font-style",
  "font-weight",
  "line-height",
  "text-align",
  "text-decoration",
  "vertical-align",
  "white-space",
]);
const lightStyles = new Set(["color", "background-color", "border-color"]);

const XHTML = "http://www.w3.org/1999/xhtml";
const safeLink = /^(https?:\/\/|mailto:|tel:|sms:)/i;
const safeStyleValue = /^[a-z0-9#,.% ()+\- /]+$/i;
const loadsOrResolves = /\b(?:url|attr|var)\s*\(/i;

function copyAttributes(from: Element, to: HTMLElement) {
  for (const name of attributes) {
    const value = from.getAttribute(name);
    if (value !== null) to.setAttribute(name, value);
  }
}

function copyLink(from: Element, to: HTMLElement) {
  const href = from.getAttribute("href")?.trim() ?? "";
  if (safeLink.test(href)) to.setAttribute("href", href);
}

function resolveImage(source: string, inlineImages: Record<string, string>): string | undefined {
  if (!source.toLowerCase().startsWith("cid:")) return source;
  const cid = source.slice(4).replace(/^<|>$/g, "").toLowerCase();
  return cid ? inlineImages[cid] : source;
}

function copyImageSource(from: Element, to: HTMLElement, inlineImages: Record<string, string>) {
  const src = resolveImage(from.getAttribute("src")?.trim() ?? "", inlineImages);
  if (!src || !isImageSource(src)) return;
  to.setAttribute("src", src);
  to.setAttribute("referrerpolicy", "no-referrer");
}

function copyStyles(from: HTMLElement, to: HTMLElement, light: boolean) {
  for (const name of Array.from(from.style)) {
    if (!layoutStyles.has(name) && !(light && lightStyles.has(name))) continue;
    const value = from.style.getPropertyValue(name);
    if (safeStyleValue.test(value) && !loadsOrResolves.test(value)) {
      to.style.setProperty(name, value);
    }
  }
}

function letTableShrink(table: HTMLElement) {
  const limit = tableWidthLimit(table.style.width || table.getAttribute("width"));
  if (!limit) return;
  table.removeAttribute("width");
  table.style.width = "100%";
  table.style.maxWidth = limit;
}

export function safeHtml(html: string, light: boolean, inlineImages: Record<string, string>) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const clean = parsed.implementation.createHTMLDocument("");

  function safeCopy(from: Element): HTMLElement {
    const tag = from.localName;
    const to = clean.createElement(tag);
    copyAttributes(from, to);
    if (tag === "a") copyLink(from, to);
    if (tag === "img") copyImageSource(from, to, inlineImages);
    if (from instanceof HTMLElement) copyStyles(from, to, light);
    if (tag === "table") letTableShrink(to);
    return to;
  }

  function copyChildren(from: Node, into: HTMLElement) {
    for (const child of Array.from(from.childNodes)) copy(child, into);
  }

  function copy(from: Node, into: HTMLElement) {
    if (from.nodeType === Node.TEXT_NODE) {
      into.append(clean.createTextNode(from.textContent ?? ""));
      return;
    }
    if (!(from instanceof Element) || from.namespaceURI !== XHTML) return;
    if (removed.has(from.localName)) return;
    if (!tags.has(from.localName)) return copyChildren(from, into);
    const to = safeCopy(from);
    into.append(to);
    copyChildren(from, to);
  }

  copyChildren(parsed.body, clean.body);
  return clean.body.innerHTML;
}
