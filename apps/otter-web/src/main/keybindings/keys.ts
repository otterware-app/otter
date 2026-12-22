import {
  detectPlatform,
  formatForDisplay,
  matchesKeyboardEvent,
  normalizeHotkey,
  validateHotkey,
  type HotkeyChord,
} from "@tanstack/react-hotkeys";

export const platform = detectPlatform();
export const isMacPlatform = platform === "mac";

const NAMED_KEYS = [
  "Enter",
  "Escape",
  "Tab",
  "Backspace",
  "Delete",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
];
const KEY_NAMES = new Map(NAMED_KEYS.map((name) => [name.toLowerCase(), name]));

function parseChord(value: string): HotkeyChord | null {
  const at = value.slice(0, -1).lastIndexOf("+") + 1;
  const key = value.slice(at);
  const chord = value.slice(0, at) + (KEY_NAMES.get(key.toLowerCase()) ?? key);
  const { valid, warnings } = validateHotkey(chord);
  // `Mod` stays: the same shortcuts sync to a Mac and a PC.
  return valid && !warnings.length ? normalizeHotkey(chord as HotkeyChord, platform) : null;
}

/** A shortcut as saved and written in code: "Mod+K", or "G I" for one key then another. */
export function parseKeys(value: string): HotkeyChord[] | null {
  const chords = value.trim().split(/\s+/).filter(Boolean).map(parseChord);
  return chords.length > 0 && chords.length <= 2 && chords.every((chord) => chord !== null)
    ? chords
    : null;
}

export const normalizeKeys = (value: string) => parseKeys(value)?.join(" ") ?? null;

export const keyTokens = (value: string): string[][] =>
  (parseKeys(value) ?? []).map((chord) => formatForDisplay(chord, { platform, parts: true }));

export const shortcutText = (value: string): string =>
  keyTokens(value)
    .map((tokens) => tokens.join(isMacPlatform ? "" : "+"))
    .join(" then ") || value;

/** Whether this key press is `value`, a shortcut of one step. */
export function matchesKeys(event: KeyboardEvent, value: string): boolean {
  const chords = parseKeys(value);
  return chords?.length === 1 && matchesKeyboardEvent(event, chords[0], platform);
}

export const modKeyName = isMacPlatform ? "⌘" : "Ctrl";

export const isModClick = (event: { metaKey: boolean; ctrlKey: boolean }) =>
  isMacPlatform ? event.metaKey : event.ctrlKey;
