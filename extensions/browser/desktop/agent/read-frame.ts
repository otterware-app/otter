/** Runs in each frame's isolated world: the page as a tree of what can be read and used, with refs. */
export function readFrame(prefix: string): string {
  const refs = new Map<string, Element>();
  (globalThis as unknown as { __otterRefs: Map<string, Element> }).__otterRefs = refs;
  const lines: string[] = [];
  let count = 0;
  const clip = (text: string, max = 80) => {
    const one = text.replace(/\s+/g, " ").trim();
    return one.length > max ? `${one.slice(0, max)}…` : one;
  };
  const hidden = (el: Element) => {
    if (el.getAttribute("aria-hidden") === "true") return true;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return true;
    const rect = el.getBoundingClientRect();
    return rect.width === 0 && rect.height === 0 && style.display !== "contents";
  };
  const roleOf = (el: Element): string | null => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a" && el.hasAttribute("href")) return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "iframe") return "iframe";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "img" && el.getAttribute("alt")) return "img";
    if (tag === "input") {
      const type = (el as HTMLInputElement).type;
      if (type === "hidden") return null;
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      if (type === "checkbox" || type === "radio") return type;
      return "textbox";
    }
    if ((el as HTMLElement).isContentEditable && !el.parentElement?.isContentEditable) {
      return "textbox";
    }
    // Something made focusable to be clicked (a CAPTCHA's image tiles).
    if ((el as HTMLElement).tabIndex >= 0 && el.hasAttribute("tabindex")) return "button";
    return null;
  };
  const nameOf = (el: Element): string => {
    const labelledBy = el.getAttribute("aria-labelledby");
    const byIds = labelledBy
      ?.split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "")
      .join(" ");
    const input = el as HTMLInputElement;
    const label = input.labels?.[0]?.textContent;
    return clip(
      el.getAttribute("aria-label") ||
        byIds ||
        label ||
        el.getAttribute("placeholder") ||
        el.getAttribute("title") ||
        el.getAttribute("alt") ||
        (["button", "submit"].includes(input.type) ? input.value : "") ||
        (el as HTMLElement).innerText ||
        "",
    );
  };
  const interactive = new Set([
    "link",
    "button",
    "textbox",
    "searchbox",
    "combobox",
    "checkbox",
    "radio",
    "switch",
    "tab",
    "menuitem",
    "menuitemcheckbox",
    "option",
    "slider",
    "spinbutton",
    "treeitem",
    "listbox",
  ]);
  const walk = (node: Node, depth: number) => {
    if (lines.length > 1500) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const text = clip(node.textContent ?? "", 160);
      if (text) lines.push(`${"  ".repeat(depth)}- text: ${text}`);
      return;
    }
    if (!(node instanceof Element)) return;
    if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"].includes(node.tagName.toUpperCase())) {
      return;
    }
    if (hidden(node)) return;
    const role = roleOf(node);
    let next = depth;
    if (role && (interactive.has(role) || role === "iframe")) {
      const ref = `${prefix}e${++count}`;
      refs.set(ref, node);
      const input = node as HTMLInputElement;
      const state = [
        node === node.ownerDocument.activeElement ? "focused" : "",
        input.disabled ? "disabled" : "",
        role === "checkbox" || role === "radio" ? (input.checked ? "checked" : "unchecked") : "",
        node.getAttribute("aria-expanded") === "true" ? "expanded" : "",
        node.getAttribute("aria-selected") === "true" ? "selected" : "",
      ].filter(Boolean);
      const value =
        role === "textbox" || role === "combobox" || role === "searchbox"
          ? input.type === "password" || /password/.test(input.autocomplete)
            ? input.value
              ? ' value="••••"'
              : ""
            : input.value
              ? ` value="${clip(input.value, 60)}"`
              : ""
          : "";
      const type = node.tagName === "INPUT" && input.type !== "text" ? ` type=${input.type}` : "";
      lines.push(
        `${"  ".repeat(depth)}- ${role} "${nameOf(node)}"${type}${value}${state.length ? ` [${state.join(", ")}]` : ""} [ref=${ref}]`,
      );
      if (role !== "iframe" && role !== "textbox") next = depth + 1;
      if (node.tagName === "SELECT") {
        for (const option of (node as HTMLSelectElement).options) {
          lines.push(
            `${"  ".repeat(depth + 1)}- option "${clip(option.text)}"${option.selected ? " [selected]" : ""}`,
          );
        }
        return;
      }
      if (role === "link" || role === "button") {
        // Their text is their name.
        return;
      }
    } else if (role === "heading" || role === "img") {
      lines.push(`${"  ".repeat(depth)}- ${role} "${nameOf(node)}"`);
      return;
    }
    const root = (node as HTMLElement).shadowRoot;
    for (const child of root ? root.childNodes : node.childNodes) walk(child, next);
  };
  walk(document.body ?? document.documentElement, 0);
  return lines.join("\n");
}
