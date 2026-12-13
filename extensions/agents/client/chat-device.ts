import { host } from "@otter/client/host";

const OWNER_KEY = "gmail:chat-owner";
const fields = [
  "active",
  "active-tabs",
  "open-requests",
  "drafts",
  "new-drafts",
  "pending",
] as const;
type Field = (typeof fields)[number];

const key = (owner: string, field: Field) => `gmail:chat-${field}:${owner}`;

function read(name: string) {
  try {
    return host().storage.get(name);
  } catch {
    return null;
  }
}

function write(name: string, value: string) {
  try {
    host().storage.set(name, value);
    return true;
  } catch {
    return false;
  }
}

let selected: string | undefined;

/** A window still closing on an old account can only write that account's own keys. */
export function selectChatStorage(owner: string | undefined) {
  const previous = selected ?? read(OWNER_KEY);
  selected = owner ?? "";
  if (previous === owner) return;
  if (previous) {
    for (const field of fields) write(key(previous, field), "");
  }
  write(OWNER_KEY, owner ?? "");
}

export function readChatStorage<T>(owner: string, field: Field, fallback: T, limit = Infinity): T {
  try {
    const value = read(key(owner, field));
    if (!value || value.length > limit) return fallback;
    return (JSON.parse(value) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

export function readChatMap(owner: string, field: "drafts" | "active-tabs" | "open-requests") {
  const saved = readChatStorage<Record<string, string>>(owner, field, {});
  if (typeof saved !== "object" || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).filter(([, value]) => typeof value === "string"));
}

export function writeChatStorage(owner: string, field: Field, value: unknown, limit = Infinity) {
  try {
    const encoded = value === undefined ? "" : JSON.stringify(value);
    const name = key(owner, field);
    if (encoded.length > limit || !write(name, encoded)) return false;
    return field !== "pending" || read(name) === encoded;
  } catch {
    return false;
  }
}
