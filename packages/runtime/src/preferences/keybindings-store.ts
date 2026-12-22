import type { KeybindingRule, KeybindingsFile } from "@otter/contracts/operations";
export type { KeybindingRule, KeybindingsFile } from "@otter/contracts/operations";
import { captureBackend } from "../cache.ts";
import { utf8Decode } from "@otter/shared/bytes";
import { logger } from "../logger.ts";
import { platform } from "../platform.ts";

export const KEYBINDINGS_FILE = "keybindings.json";

const MAX_RULES = 256;

function asRule(value: unknown): KeybindingRule | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.key !== "string" || typeof v.command !== "string") return null;
  const key = v.key.trim();
  const command = v.command.trim();
  return key.length <= 64 && command && command.length <= 128 ? { key, command } : null;
}

export async function readKeybindings(): Promise<KeybindingsFile> {
  const bytes = await platform()
    .files.read(KEYBINDINGS_FILE)
    .catch(() => null);
  if (!bytes) return { rules: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(utf8Decode(bytes));
  } catch {
    return { rules: [] };
  }
  if (!Array.isArray(parsed)) return { rules: [] };
  const rules = parsed
    .slice(0, MAX_RULES)
    .map(asRule)
    .filter((r): r is KeybindingRule => r !== null);
  return { rules };
}

export function cleanKeybindings(rules: unknown): KeybindingRule[] {
  if (!Array.isArray(rules)) throw new Error("rules must be an array");
  return rules
    .map(asRule)
    .filter((r): r is KeybindingRule => r !== null)
    .slice(-MAX_RULES);
}

export async function writeKeybindings(
  rules: unknown,
  assertActive: () => void,
): Promise<KeybindingsFile> {
  const clean = cleanKeybindings(rules);
  const host = captureBackend();
  const { files } = platform();
  const previous = await files.read(KEYBINDINGS_FILE);
  assertActive();
  await files.write(KEYBINDINGS_FILE, JSON.stringify(clean, null, 2) + "\n");
  try {
    assertActive();
  } catch (error) {
    if (host()) {
      if (previous) await files.write(KEYBINDINGS_FILE, previous);
      else await files.remove(KEYBINDINGS_FILE);
    }
    throw error;
  }
  logger.info("keybindings", `wrote ${clean.length} rules`);
  return { rules: clean };
}
