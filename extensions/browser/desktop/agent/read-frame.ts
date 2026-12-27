export function readFrame(prefix: string): string {
  const refs = new Map<string, Element>();
  (globalThis as unknown as { __otterRefs: Map<string, Element> }).__otterRefs = refs;
  const maxLines = 1500;
  const lines: string[] = [];
  const write = (depth: number, line: string) => lines.push(`${"  ".repeat(depth)}- ${line}`);

  const clip = (text: string, max = 80) => {
    const one = text.replace(/\s+/g, " ").trim();
    return one.length > max ? `${one.slice(0, max)}…` : one;
  };

  const neverContent = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG"]);
  const hidden = (el: Element) => {
    if (el.getAttribute("aria-hidden") === "true") return true;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return true;
    const rect = el.getBoundingClientRect();
    return rect.width === 0 && rect.height === 0 && style.display !== "contents";
  };

  const rolesByTag = new Map([
    ["button", "button"],
    ["summary", "button"],
    ["select", "combobox"],
    ["textarea", "textbox"],
    ["iframe", "iframe"],
    ["h1", "heading"],
    ["h2", "heading"],
    ["h3", "heading"],
    ["h4", "heading"],
    ["h5", "heading"],
    ["h6", "heading"],
  ]);
  const rolesByInputType = new Map([
    ["button", "button"],
    ["submit", "button"],
    ["reset", "button"],
    ["image", "button"],
    ["checkbox", "checkbox"],
    ["radio", "radio"],
  ]);
  const inputRole = (type: string) =>
    type === "hidden" ? null : (rolesByInputType.get(type) ?? "textbox");
  const tagRole = (el: Element, tag: string) => {
    if (tag === "a") return el.hasAttribute("href") ? "link" : undefined;
    if (tag === "img") return el.getAttribute("alt") ? "img" : undefined;
    return rolesByTag.get(tag);
  };
  const behaviorRole = (el: HTMLElement) => {
    const outermostEditor = el.isContentEditable && !el.parentElement?.isContentEditable;
    if (outermostEditor) return "textbox";
    const madeFocusable = el.tabIndex >= 0 && el.hasAttribute("tabindex");
    return madeFocusable ? "button" : null;
  };
  const roleOf = (el: Element): string | null => {
    const explicit = el.getAttribute("role");
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "input") return inputRole((el as HTMLInputElement).type);
    return tagRole(el, tag) ?? behaviorRole(el as HTMLElement);
  };

  const labelledByText = (el: Element) =>
    el
      .getAttribute("aria-labelledby")
      ?.split(/\s+/)
      .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "")
      .join(" ");
  const inputButtonLabel = (el: Element) => {
    const input = el as HTMLInputElement;
    return el.tagName === "INPUT" && ["button", "submit"].includes(input.type) ? input.value : "";
  };
  const nameOf = (el: Element): string =>
    clip(
      el.getAttribute("aria-label") ||
        labelledByText(el) ||
        (el as HTMLInputElement).labels?.[0]?.textContent ||
        el.getAttribute("placeholder") ||
        el.getAttribute("title") ||
        el.getAttribute("alt") ||
        inputButtonLabel(el) ||
        (el as HTMLElement).innerText ||
        "",
    );

  const typeSuffix = (el: Element) => {
    const { type } = el as HTMLInputElement;
    return el.tagName === "INPUT" && type !== "text" ? ` type=${type}` : "";
  };
  const valueRoles = new Set(["textbox", "combobox", "searchbox"]);
  const valueSuffix = (input: HTMLInputElement, role: string) => {
    if (!valueRoles.has(role) || !input.value) return "";
    const secret = input.type === "password" || /password/.test(input.autocomplete);
    return ` value="${secret ? "••••" : clip(input.value, 60)}"`;
  };
  const checkedState = (input: HTMLInputElement, role: string) => {
    if (role !== "checkbox" && role !== "radio") return "";
    return input.checked ? "checked" : "unchecked";
  };
  const stateSuffix = (el: Element, role: string) => {
    const states = [
      el === el.ownerDocument.activeElement && "focused",
      (el as HTMLInputElement).disabled && "disabled",
      checkedState(el as HTMLInputElement, role),
      el.getAttribute("aria-expanded") === "true" && "expanded",
      el.getAttribute("aria-selected") === "true" && "selected",
    ].filter(Boolean);
    return states.length ? ` [${states.join(", ")}]` : "";
  };

  const rolesWithRefs = new Set([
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
    "iframe",
  ]);
  const rolesNamedByTheirContent = new Set(["link", "button", "heading", "img"]);
  const rolesThatDontIndent = new Set(["iframe", "textbox"]);

  const refOf = (el: Element) => {
    for (const [ref, known] of refs) if (known === el) return ref;
    const ref = `${prefix}e${refs.size + 1}`;
    refs.set(ref, el);
    return ref;
  };
  /** What was cut can be read in full by the ref of the element it's in. */
  const refIfCut = (text: string, el: Element | null) =>
    el && text.endsWith("…") ? ` [ref=${refOf(el)}]` : "";
  const writeWithRef = (el: Element, role: string, depth: number) => {
    const ref = refOf(el);
    const details =
      typeSuffix(el) + valueSuffix(el as HTMLInputElement, role) + stateSuffix(el, role);
    write(depth, `${role} "${nameOf(el)}"${details} [ref=${ref}]`);
  };
  const writeOptions = (select: HTMLSelectElement, depth: number) => {
    for (const option of select.options) {
      write(depth, `option "${clip(option.text)}"${option.selected ? " [selected]" : ""}`);
    }
  };
  const writeText = (node: Node, depth: number) => {
    const text = clip(node.textContent ?? "", 160);
    const root = node.getRootNode();
    const el = node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
    if (text) write(depth, `text: ${text}${refIfCut(text, el)}`);
  };
  const walkChildren = (el: Element, depth: number) => {
    for (const child of (el.shadowRoot ?? el).childNodes) walk(child, depth);
  };
  const walkElement = (el: Element, depth: number) => {
    const role = roleOf(el) ?? "";
    const hasRef = rolesWithRefs.has(role);
    if (hasRef) writeWithRef(el, role, depth);
    else if (rolesNamedByTheirContent.has(role)) {
      const name = nameOf(el);
      write(depth, `${role} "${name}"${role === "heading" ? refIfCut(name, el) : ""}`);
    }

    if (hasRef && el.tagName === "SELECT") {
      return writeOptions(el as HTMLSelectElement, depth + 1);
    }
    if (rolesNamedByTheirContent.has(role)) return;
    walkChildren(el, hasRef && !rolesThatDontIndent.has(role) ? depth + 1 : depth);
  };
  const walk = (node: Node, depth: number) => {
    if (lines.length > maxLines) return;
    if (node.nodeType === Node.TEXT_NODE) return writeText(node, depth);
    if (!(node instanceof Element) || neverContent.has(node.tagName.toUpperCase())) return;
    if (!hidden(node)) walkElement(node, depth);
  };

  walk(document.body ?? document.documentElement, 0);
  if (lines.length > maxLines) lines.push("… (cut: the page is long)");
  return lines.join("\n");
}
