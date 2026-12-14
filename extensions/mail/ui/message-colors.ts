const responsiveTables = `
@supports (width: min(100%, attr(width px))) {
  :where(table[role="presentation"][width]:not([width*="%"])) {
    width: min(100%, attr(width px));
  }
}`;

// The frame is sized to its content, so a template's `html { height: 100% }` (sizing the content
// to the frame) would keep the frame from ever shrinking.
const messageBodyPrelude = (fontSize: number) => `<style>
:root { color-scheme: light; }
html:root { height: auto !important; }
${responsiveTables}
body {
  margin: 10px;
  background: #ffffff;
  color: #1f1f1f;
  font-family: -apple-system, system-ui, Helvetica, Arial, sans-serif;
  font-size: ${fontSize}px;
  line-height: 1.45;
  word-break: break-word;
}
a { color: #e34500; }
blockquote { border-left: 3px solid #d6d6d6; padding-left: 12px; margin: 4px 0; color: #555555; }
[data-otter-phone] { cursor: pointer; border-radius: 4px; text-decoration: underline dotted rgb(128 128 128 / 70%); text-underline-offset: 3px; }
[data-otter-phone]:hover { background: rgb(128 128 128 / 20%); box-shadow: 0 0 0 2px rgb(128 128 128 / 20%); }
</style>`;

const messageBodyPreludeDark = (fontSize: number) => `<style>
:root { color-scheme: dark; }
html:root { height: auto !important; }
${responsiveTables}
html, body { background: transparent; }
body {
  margin: 0;
  color: #e6e6e6;
  font-family: -apple-system, system-ui, Helvetica, Arial, sans-serif;
  font-size: ${fontSize}px;
  line-height: 1.45;
  word-break: break-word;
}
a { color: #7cacf8; }
blockquote { border-left: 3px solid #3a3a3a; padding-left: 12px; margin: 4px 0; color: #a3a3a3; }
hr { border: none; border-top: 1px solid #333333; }
[data-otter-phone] { cursor: pointer; border-radius: 4px; text-decoration: underline dotted rgb(128 128 128 / 70%); text-underline-offset: 3px; }
[data-otter-phone]:hover { background: rgb(128 128 128 / 20%); box-shadow: 0 0 0 2px rgb(128 128 128 / 20%); }
</style>`;

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === rn
      ? (gn - bn) / d + (gn < bn ? 6 : 0)
      : max === gn
        ? (bn - rn) / d + 2
        : (rn - gn) / d + 4;
  return [h / 6, s, l];
}

/**
 * On the dark canvas, text the email colored dark (black body copy, navy
 * links, grey footers) would vanish. Only where such text sits directly on
 * the canvas — no background of its own anywhere up its ancestry — flip its
 * lightness (hue kept, so links stay blue and accents stay recognizable).
 * Anything inside an element that paints a background or background image is
 * a designed "island" (a white invite card, a newsletter body) and is left
 * exactly as the sender styled it.
 */
function adaptForDarkCanvas(doc: Document | null | undefined) {
  if (!doc?.body) return;
  const onCanvasCache = new WeakMap<Element, boolean>();
  const onCanvas = (start: Element): boolean => {
    const cached = onCanvasCache.get(start);
    if (cached !== undefined) return cached;
    const chain: Element[] = [];
    let node: Element | null = start;
    let result = true;
    while (node && node !== doc.documentElement) {
      const hit = onCanvasCache.get(node);
      if (hit !== undefined) {
        result = hit;
        break;
      }
      chain.push(node);
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") {
        result = false;
        break;
      }
      const bg = parseRgb(style.backgroundColor);
      if (bg && bg.a > 0.05) {
        result = false;
        break;
      }
      node = node.parentElement;
    }
    for (const el of chain) onCanvasCache.set(el, result);
    return result;
  };
  const updates: Array<[HTMLElement, string]> = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const element = node as HTMLElement;
    let hasOwnText = false;
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").trim().length > 0) {
        hasOwnText = true;
        break;
      }
    }
    if (!hasOwnText) continue;
    const color = parseRgb(getComputedStyle(element).color);
    if (!color || color.a < 0.05) continue;
    if (relativeLuminance(color.r, color.g, color.b) >= 0.18) continue;
    if (!onCanvas(element)) continue;
    const [h, sat, l] = rgbToHsl(color.r, color.g, color.b);
    const lightness = Math.min(0.9, Math.max(0.72, 1 - l));
    const hsl = `hsl(${Math.round(h * 360)} ${Math.round(sat * 85)}% ${Math.round(lightness * 100)}%)`;
    updates.push([element, hsl]);
  }
  for (const [element, hsl] of updates) {
    element.style.setProperty("color", hsl, "important");
  }
}

function fixLightOnLightText(doc: Document | null | undefined) {
  if (!doc?.body) return;
  const bgCache = new WeakMap<Element, number | null>();
  const paintedBg = (start: Element): number | null => {
    if (bgCache.has(start)) return bgCache.get(start) ?? null;
    const chain: Element[] = [];
    let node: Element | null = start;
    let result: number | null = null;
    while (node && node !== doc.documentElement) {
      if (bgCache.has(node)) {
        result = bgCache.get(node) ?? null;
        break;
      }
      chain.push(node);
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") {
        result = null;
        break;
      }
      const bg = parseRgb(style.backgroundColor);
      if (bg && bg.a > 0.5) {
        result = relativeLuminance(bg.r, bg.g, bg.b);
        break;
      }
      node = node.parentElement;
    }
    for (const el of chain) bgCache.set(el, result);
    return result;
  };
  const updates: HTMLElement[] = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const element = node as HTMLElement;
    let hasOwnText = false;
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").trim().length > 0) {
        hasOwnText = true;
        break;
      }
    }
    if (!hasOwnText) continue;
    const color = parseRgb(getComputedStyle(element).color);
    if (!color || color.a < 0.05) continue;
    const bg = paintedBg(element);
    if (bg === null || bg < 0.5) continue;
    const text = relativeLuminance(color.r, color.g, color.b);
    const contrast = (Math.max(text, bg) + 0.05) / (Math.min(text, bg) + 0.05);
    if (contrast >= 3) continue;
    updates.push(element);
  }
  for (const element of updates) {
    element.style.setProperty("color", "#1f1f1f", "important");
  }
}

/**
 * The email canvas is always white, but the reader's WebView carries the app's
 * dark appearance, so `prefers-color-scheme` evaluates to `dark` INSIDE the
 * iframe (a CSS `color-scheme: light` on :root doesn't change that). Emails that
 * ship a `@media (prefers-color-scheme: dark)` variant then flip their text to
 * white on our white card and become unreadable. Disable only those dark-scheme
 * media rules so the email's light/default styling (dark text) always wins.
 */
function neutralizeDarkScheme(doc: Document | null | undefined) {
  if (!doc) return;
  const isDark = (m: MediaList) => /prefers-color-scheme\s*:\s*dark/i.test(m.mediaText);
  const walk = (rules: CSSRuleList | undefined) => {
    if (!rules) return;
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSMediaRule) {
        if (isDark(rule.media)) {
          try {
            rule.media.mediaText = "not all";
          } catch {
            /* some engines reject reassigning mediaText — ignore */
          }
        } else {
          walk(rule.cssRules);
        }
      }
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      if (sheet.media && isDark(sheet.media)) sheet.media.mediaText = "not all";
      walk(sheet.cssRules);
    } catch {
      /* cross-origin or unreadable stylesheet: skip */
    }
  }
}

function relativeLuminance(r: number, g: number, b: number): number {
  const s = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * s(r) + 0.7152 * s(g) + 0.0722 * s(b);
}

function parseRgb(value: string): { r: number; g: number; b: number; a: number } | null {
  const m = value.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const [r, g, b, a = 1] = m[1].split(",").map((s) => parseFloat(s.trim()));
  if ([r, g, b].some(Number.isNaN)) return null;
  return { r, g, b, a };
}

/**
 * Some templates set white text via a mechanism `neutralizeDarkScheme` can't
 * reach — a CSS custom-property fallback baked into the declaration itself
 * (`color: var(--text, #fff)`), or plain unconditional white with no light
 * variant at all. Rather than chase every authoring pattern, directly measure
 * each text-owning element's rendered contrast and force a readable color
 * only where it's actually near-white on a near-white (our forced canvas)
 * background — untouched otherwise, so intentional design colors survive.
 */
function fixWhiteOnWhiteText(doc: Document | null | undefined) {
  if (!doc?.body) return;
  const lumCache = new WeakMap<Element, number>();
  const effectiveBgLuminance = (start: Element): number => {
    const cached = lumCache.get(start);
    if (cached !== undefined) return cached;
    const chain: Element[] = [];
    let node: Element | null = start;
    let result = 1;
    while (node && node !== doc.documentElement) {
      const hit = lumCache.get(node);
      if (hit !== undefined) {
        result = hit;
        break;
      }
      chain.push(node);
      const style = getComputedStyle(node);
      // A background image (hero banner, etc.) could be dark under white text
      // legitimately — we can't sample its pixels, so leave the text alone
      // rather than risk turning readable white-on-photo into unreadable
      // dark-on-photo.
      if (style.backgroundImage !== "none") {
        result = 0;
        break;
      }
      const bg = parseRgb(style.backgroundColor);
      if (bg && bg.a > 0.05) {
        result = relativeLuminance(bg.r, bg.g, bg.b);
        break;
      }
      node = node.parentElement;
    }
    for (const el of chain) lumCache.set(el, result);
    return result;
  };
  const updates: HTMLElement[] = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_ELEMENT);
  let el: Node | null;
  while ((el = walker.nextNode())) {
    const element = el as HTMLElement;
    let hasOwnText = false;
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === Node.TEXT_NODE && (child.textContent ?? "").trim().length > 0) {
        hasOwnText = true;
        break;
      }
    }
    if (!hasOwnText) continue;
    const color = parseRgb(getComputedStyle(element).color);
    if (!color) continue;
    if (relativeLuminance(color.r, color.g, color.b) < 0.85) continue;
    if (effectiveBgLuminance(element) < 0.85) continue;
    updates.push(element);
  }
  for (const element of updates) {
    element.style.setProperty("color", "#1f1f1f", "important");
  }
}

export function messageFrameHtml(html: string, dark: boolean, fontSize: number) {
  return (dark ? messageBodyPreludeDark : messageBodyPrelude)(fontSize) + html;
}

export function adaptMessageColors(doc: Document | null | undefined, dark: boolean) {
  if (dark) {
    adaptForDarkCanvas(doc);
    fixLightOnLightText(doc);
  } else {
    neutralizeDarkScheme(doc);
    fixWhiteOnWhiteText(doc);
  }
}
