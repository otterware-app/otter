import { isMacPlatform, parseStroke } from "../keybindings/keys";

const KEY_NAMES: Record<string, string> = {
  space: "Space",
  enter: "Return",
  escape: "Escape",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  "+": "Plus",
};

/**
 * A recorded stroke ("mod+alt+c", keys.ts' form) as Electron's accelerator ("Alt+Command+C").
 * Null for a sequence or a stroke without Command, Control or Option: it would catch typing everywhere.
 */
export function toAccelerator(stroke: string): string | null {
  if (/\s/.test(stroke.trim())) return null;
  const s = parseStroke(stroke);
  if (!s) return null;
  const command = s.metaKey || (s.modKey && isMacPlatform);
  const control = s.ctrlKey || (s.modKey && !isMacPlatform);
  if (!command && !control && !s.altKey) return null;
  const key = s.key === " " ? "Space" : (KEY_NAMES[s.key] ?? s.key.toUpperCase());
  return [control && "Control", s.altKey && "Alt", s.shiftKey && "Shift", command && "Command", key]
    .filter(Boolean)
    .join("+");
}

const MODIFIERS: Record<string, string> = {
  command: "meta",
  cmd: "meta",
  commandorcontrol: "mod",
  cmdorctrl: "mod",
  control: "ctrl",
  ctrl: "ctrl",
  alt: "alt",
  option: "alt",
  shift: "shift",
  super: "meta",
  meta: "meta",
};

const KEYS_BY_NAME = Object.fromEntries(
  Object.entries(KEY_NAMES).map(([key, name]) => [name.toLowerCase(), key]),
);

/** An accelerator back in keys.ts' form, to show it as the app shows shortcuts (⌥⌘C). */
export function fromAccelerator(accelerator: string): string | null {
  const tokens = accelerator.split("+");
  const key = tokens.pop()?.toLowerCase();
  if (!key) return null;
  const modifiers = tokens.map((t) => MODIFIERS[t.toLowerCase()]);
  if (modifiers.some((m) => !m)) return null;
  return [...modifiers, KEYS_BY_NAME[key] ?? key].join("+");
}
