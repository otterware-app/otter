/** What a tab may load: the address bar's, a link opened in a new tab's. */
export function isPageUrl(url: string): boolean {
  return /^(https?|chrome-extension):/i.test(url);
}

type Popup = { open: "window" | "tab" | "none"; reason: string };

/**
 * What a page opening a window gets (window.open, a target=_blank link), apart from what a tab
 * may load: a blank window its opener fills or navigates, or a blob of the opener's own origin,
 * open as a window, the only place that keeps its opener; nothing else outside pages.
 */
export function popupPolicy(url: string, disposition: string, openers: string[]): Popup {
  const parsed = URL.parse(url);
  if (!parsed) return { open: "none", reason: "malformed" };
  if (isPageUrl(url)) {
    return disposition === "new-window"
      ? { open: "window", reason: "popup" }
      : { open: "tab", reason: "tab" };
  }
  if (parsed.protocol === "about:" && parsed.pathname === "blank") {
    return { open: "window", reason: "blank" };
  }
  if (parsed.protocol === "blob:") {
    const origin = parsed.origin;
    const own =
      /^https?:/.test(origin) && openers.some((opener) => URL.parse(opener)?.origin === origin);
    return own
      ? { open: "window", reason: "same-origin-blob" }
      : { open: "none", reason: "foreign-blob" };
  }
  return { open: "none", reason: "scheme" };
}

const SCHEMES = new Set(["about", "blob", "data", "javascript", "file", "mailto"]);

/** A known scheme's name, else "other": an app's own scheme says what's installed. */
export const schemeOf = (url: string) => {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase() ?? "";
  return SCHEMES.has(scheme) ? scheme : "other";
};
