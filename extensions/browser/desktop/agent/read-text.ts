/** Runs in the page, from its source alone: the text shown in an element (or the page), its lines kept. */
export function readText(ref: string | null): string | null {
  const refs = (globalThis as unknown as { __otterRefs?: Map<string, Element> }).__otterRefs;
  const start = ref === null ? document.body : refs?.get(ref);
  if (!start?.isConnected) return null;

  const neverContent = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"]);
  // innerText of an element that isn't rendered is its source text, hidden parts included.
  const shown = (el: Element) => {
    if (neverContent.has(el.tagName)) return false;
    let box: Element | null = el;
    while (box && getComputedStyle(box).display === "contents") box = box.parentElement;
    return !box || box.checkVisibility({ visibilityProperty: true });
  };
  const textOf = (el: Element): string => {
    if (!shown(el)) return "";
    const inShadow = [el, ...el.querySelectorAll("*")]
      .filter((host) => host.shadowRoot && shown(host))
      .flatMap((host) => [...host.shadowRoot!.children].map(textOf));
    return [(el as HTMLElement).innerText ?? "", ...inShadow].filter(Boolean).join("\n");
  };

  if (start.tagName !== "INPUT" && start.tagName !== "TEXTAREA") return textOf(start);
  const field = start as HTMLInputElement;
  if (!shown(field) || field.type === "hidden") return "";
  const secret = field.type === "password" || /password/.test(field.autocomplete);
  return secret && field.value ? "••••" : field.value;
}
