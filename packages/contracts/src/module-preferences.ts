export type ModuleOverrides = Readonly<Record<string, boolean>>;

export const extensionPreference = (id: string) => `extension:${id}`;
export const featurePreference = (id: string) => `feature:${id}`;

export function isInstalledPreference(id: string) {
  return id.startsWith("ext-") || id.includes(".");
}

function parse(raw: string | null | undefined): unknown {
  if (!raw) return;
  try {
    return JSON.parse(raw);
  } catch {
    return;
  }
}

function storedChoices(raw: string | null | undefined, disabled?: string | null) {
  const value = parse(raw);
  if (value && typeof value === "object" && !Array.isArray(value)) return Object.entries(value);
  const list = parse(disabled);
  if (!Array.isArray(list) || !list.every((id) => typeof id === "string")) return [];
  return list.map((id): [string, boolean] => [id === "otter-drive" ? "drive" : id, false]);
}

const drive = extensionPreference("otter-drive");
const renamed = {
  todoist: extensionPreference("todoist"),
  "sign-in-codes": featurePreference("sign-in-codes"),
  "calendar-invites": featurePreference("calendar-invites"),
  translation: featurePreference("translation"),
};

export function parseModuleOverrides(
  raw: string | null | undefined,
  disabled?: string | null,
): ModuleOverrides {
  const choices = Object.fromEntries(
    storedChoices(raw, disabled).filter(
      (entry): entry is [string, boolean] =>
        typeof entry[1] === "boolean" && !isInstalledPreference(entry[0]),
    ),
  );
  for (const [old, key] of Object.entries(renamed)) {
    if (!Object.hasOwn(choices, old)) continue;
    choices[key] ??= choices[old];
    delete choices[old];
  }
  // Accounting requires an explicit module opt-in, even when its package was enabled.
  if (choices["otter-accounting"] === false) choices.accounting ??= false;
  delete choices["otter-accounting"];
  if ((choices.drive ?? choices["otter-drive"]) === false) choices[drive] ??= false;
  delete choices["otter-drive"];
  return choices;
}

export function serializeModuleOverrides(overrides: ModuleOverrides): string {
  // A hidden sidebar entry without a package choice meant Drive was disabled on older devices.
  if (overrides.drive === false && overrides[drive] === undefined)
    return JSON.stringify({ ...overrides, [drive]: true });
  return JSON.stringify(overrides);
}
