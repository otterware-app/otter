import type { KeybindingRule, KeybindingsFile } from "@otter/contracts/operations";
export type { KeybindingRule, KeybindingsFile } from "@otter/contracts/operations";
import { captureBackend } from "../runtime/cache.ts";
import { utf8Decode } from "../runtime/bytes.ts";
import { logger } from "../runtime/logger.ts";
import { platform } from "../runtime/platform.ts";

export const KEYBINDINGS_FILE = "keybindings.json";

const MAX_RULES = 256;

function asRule(value: unknown): KeybindingRule | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const key = typeof v.key === "string" ? v.key.trim() : "";
  const command = typeof v.command === "string" ? v.command.trim() : "";
  if (!key || key.length > 64 || !command || command.length > 128) return null;
  if (v.when === undefined || v.when === null || v.when === "") return { key, command };
  if (typeof v.when !== "string" || v.when.trim().length > 256) return null;
  const when = v.when.trim();
  return when ? { key, command, when } : { key, command };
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
