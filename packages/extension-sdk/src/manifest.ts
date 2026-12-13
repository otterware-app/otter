import { z } from "zod";

export const EXTENSION_API_VERSION = 1;
export const extensionApiVersion = z.literal(EXTENSION_API_VERSION, {
  error: ({ input }) => {
    const received = Number.isSafeInteger(input) ? `, received ${input}` : " as a number";
    return `Expected Otter extension API ${EXTENSION_API_VERSION}${received}. Rebuild with the SDK for this Otter release.`;
  },
});

export const APP_PLATFORMS = ["mac", "linux", "web", "ios"] as const;
export type AppPlatform = (typeof APP_PLATFORMS)[number];
export type Contribution = { id: string; title: string };

export type CommonContributions = {
  modules?: readonly Contribution[];
  connectionProviders?: readonly Contribution[];
  commands?: readonly Contribution[];
  messageActions?: readonly Contribution[];
  tools?: readonly Contribution[];
  settings?: readonly Contribution[];
};

export type ExtensionManifestBase<Contributions = CommonContributions> = {
  apiVersion: typeof EXTENSION_API_VERSION;
  id: string;
  name: string;
  description: string;
  dataUse: string;
  platforms?: readonly AppPlatform[];
  contributes: Contributions;
  permissions?: readonly string[];
};

export const EXTENSION_PERMISSIONS = [
  "storage.local",
  "mail.readSelectedSubject",
  "agent.read",
  "agent.write",
] as const;
export type ExtensionPermission = (typeof EXTENSION_PERMISSIONS)[number];

export const PERMISSION_LABELS: Record<ExtensionPermission, string> = {
  "storage.local": "Keep its own lists on this device",
  "mail.readSelectedSubject": "Save the subject of a message you choose",
  "agent.read": "Let agents see list names and search items",
  "agent.write": "Let agents see list names and add items",
};

export const label = (limit: number) =>
  z
    .string()
    .min(1)
    .max(limit)
    .regex(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+$/u)
    .refine((value) => value === value.trim() && /[\p{L}\p{N}\p{P}\p{S}]/u.test(value));

export const RESERVED_PUBLISHERS = ["otter", "otterware"] as const;
export const packageId = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .max(37);
export const contributionId = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .max(20);
export const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const permissionList = z
  .array(z.enum(EXTENSION_PERMISSIONS))
  .max(EXTENSION_PERMISSIONS.length)
  .refine((items) => new Set(items).size === items.length, "Duplicate permission.");

const contribution = z.strictObject({ id: contributionId, title: label(64) });
const action = contribution.extend({ action: z.enum(["create", "list"]) });
const toolPermission = (tool: z.infer<typeof action>) =>
  tool.action === "create" ? "agent.write" : "agent.read";

const contributions = z
  .strictObject({
    modules: z
      .array(contribution)
      .length(1)
      .optional()
      .describe("A workspace to list, add and complete items."),
    connectionProviders: z
      .array(contribution)
      .length(1)
      .describe("One type of local list. Each connection owns an independent list."),
    commands: z
      .array(action)
      .min(1)
      .max(6)
      .optional()
      .describe("Palette commands. A list command also enables search."),
    messageActions: z
      .array(contribution.extend({ action: z.literal("create") }))
      .length(1)
      .optional()
      .describe(
        "Copy only the confirmed subject of a selected message with mail.readSelectedSubject.",
      ),
    tools: z
      .array(action)
      .min(1)
      .max(4)
      .optional()
      .describe("Use agent.read for list and agent.write for create. Both expose list names."),
    settings: z
      .array(contribution)
      .length(1)
      .optional()
      .describe("A label for managing connections in Settings."),
  })
  .refine(
    (value) =>
      Object.values(value).every(
        (items) =>
          items === undefined || new Set(items.map((item) => item.id)).size === items.length,
      ),
    "Contribution IDs must be unique within each surface.",
  );

export const manifest = z
  .strictObject({
    apiVersion: extensionApiVersion,
    id: packageId
      .refine(
        (id) => !RESERVED_PUBLISHERS.some((name) => id.startsWith(name + ".")),
        "This publisher is reserved. Choose your own publisher.name ID.",
      )
      .describe("Stable publisher.name ID. Keep it across upgrades."),
    name: label(64),
    description: label(280),
    dataUse: label(500).describe("Tell users what is copied, stored and shared with agents."),
    platforms: z
      .array(z.enum(["mac", "linux", "web"]))
      .min(1)
      .max(3)
      .refine((items) => new Set(items).size === items.length),
    permissions: permissionList.describe(
      "Request storage.local plus exactly the grants required by the declared actions.",
    ),
    contributes: contributions.describe(
      "Include a module, command, tool or message action. IDs are unique per surface.",
    ),
  })
  .refine(({ permissions, contributes }) => {
    const required = new Set<ExtensionPermission>(["storage.local"]);
    if (contributes.messageActions) required.add("mail.readSelectedSubject");
    for (const tool of contributes.tools ?? []) required.add(toolPermission(tool));
    return (
      required.size === permissions.length &&
      permissions.every((permission) => required.has(permission))
    );
  }, "Request exactly the permissions needed by the contributions.")
  .refine(
    ({ contributes }) =>
      !!(
        contributes.modules ||
        contributes.commands ||
        contributes.tools ||
        contributes.messageActions
      ),
    "Provide a module, command, tool or message action.",
  );

export type ExtensionManifest = z.infer<typeof manifest>;

export function defineExtension(input: ExtensionManifest): ExtensionManifest {
  return manifest.parse(input);
}

export function resolveContributions(
  manifest: ExtensionManifest,
  grants: readonly ExtensionPermission[],
): ExtensionManifest["contributes"] | null {
  if (manifest.apiVersion !== EXTENSION_API_VERSION || !grants.includes("storage.local"))
    return null;
  const contributes = { ...manifest.contributes };
  if (!grants.includes("mail.readSelectedSubject")) delete contributes.messageActions;
  if (contributes.tools)
    contributes.tools = contributes.tools.filter((tool) => grants.includes(toolPermission(tool)));
  return contributes;
}
