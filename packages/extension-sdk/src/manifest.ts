import * as S from "effect/Schema";

export const EXTENSION_API_VERSION = 1;
const versionMessage = (input: unknown) => {
  const received = Number.isSafeInteger(input) ? `, received ${input}` : " as a number";
  return `Expected Otter extension API ${EXTENSION_API_VERSION}${received}. Rebuild with the SDK for this Otter release.`;
};
export const extensionApiVersion = S.Unknown.check(
  S.makeFilter((value) => value === EXTENSION_API_VERSION || versionMessage(value)),
)
  .pipe(S.decodeTo(S.Literal(EXTENSION_API_VERSION)))
  .annotateKey({ messageMissingKey: versionMessage(undefined) });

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
  S.String.check(S.isMinLength(1))
    .check(S.isMaxLength(limit))
    .check(S.isPattern(/^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+$/u))
    .check(
      S.makeFilter((value) => value === value.trim() && /[\p{L}\p{N}\p{P}\p{S}]/u.test(value), {
        message: "Use visible text without leading or trailing whitespace.",
      }),
    );

export const RESERVED_PUBLISHERS = ["otter", "otterware"] as const;
export const packageId = S.String.check(
  S.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u),
).check(S.isMaxLength(37));
export const contributionId = S.String.check(S.isPattern(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u)).check(
  S.isMaxLength(20),
);
export const digest = S.String.check(S.isPattern(/^[a-f0-9]{64}$/u));
export const permissionList = S.mutable(S.Array(S.Literals(EXTENSION_PERMISSIONS)))
  .check(S.isMaxLength(EXTENSION_PERMISSIONS.length))
  .check(
    S.makeFilter((items) => new Set(items).size === items.length, {
      message: "Duplicate permission.",
    }),
  );

const contribution = S.Struct({ id: contributionId, title: label(64) });
const action = S.Struct({ ...contribution.fields, action: S.Literals(["create", "list"]) });
const toolPermission = (tool: typeof action.Type) =>
  tool.action === "create" ? "agent.write" : "agent.read";

const contributions = S.Struct({
  modules: S.optional(S.mutable(S.Array(contribution)).check(S.isBetweenLength(1, 1))).annotateKey({
    description: "A workspace to list, add and complete items.",
  }),
  connectionProviders: S.mutable(S.Array(contribution)).check(S.isBetweenLength(1, 1)).annotateKey({
    description: "One type of local list. Each connection owns an independent list.",
  }),
  commands: S.optional(
    S.mutable(S.Array(action)).check(S.isMinLength(1)).check(S.isMaxLength(6)),
  ).annotateKey({ description: "Palette commands. A list command also enables search." }),
  messageActions: S.optional(
    S.mutable(S.Array(S.Struct({ ...contribution.fields, action: S.Literal("create") }))).check(
      S.isBetweenLength(1, 1),
    ),
  ).annotateKey({
    description:
      "Copy only the confirmed subject of a selected message with mail.readSelectedSubject.",
  }),
  tools: S.optional(
    S.mutable(S.Array(action)).check(S.isMinLength(1)).check(S.isMaxLength(4)),
  ).annotateKey({
    description: "Use agent.read for list and agent.write for create. Both expose list names.",
  }),
  settings: S.optional(S.mutable(S.Array(contribution)).check(S.isBetweenLength(1, 1))).annotateKey(
    { description: "A label for managing connections in Settings." },
  ),
}).check(
  S.makeFilter(
    (value) =>
      Object.values(value).every(
        (items) =>
          items === undefined || new Set(items.map((item) => item.id)).size === items.length,
      ),
    { message: "Contribution IDs must be unique within each surface." },
  ),
);

export const manifest = S.Struct({
  apiVersion: extensionApiVersion,
  id: packageId
    .check(
      S.makeFilter((id) => !RESERVED_PUBLISHERS.some((name) => id.startsWith(name + ".")), {
        message: "This publisher is reserved. Choose your own publisher.name ID.",
      }),
    )
    .annotateKey({ description: "Stable publisher.name ID. Keep it across upgrades." }),
  name: label(64),
  description: label(280),
  dataUse: label(500).annotateKey({
    description: "Tell users what is copied, stored and shared with agents.",
  }),
  platforms: S.mutable(S.Array(S.Literals(["mac", "linux", "web"])))
    .check(S.isMinLength(1))
    .check(S.isMaxLength(3))
    .check(
      S.makeFilter((items) => new Set(items).size === items.length, {
        message: "Duplicate platform.",
      }),
    ),
  permissions: permissionList.annotateKey({
    description: "Request storage.local plus exactly the grants required by the declared actions.",
  }),
  contributes: contributions.annotateKey({
    description: "Include a module, command, tool or message action. IDs are unique per surface.",
  }),
})
  .check(
    S.makeFilter(({ permissions, contributes }) => {
      const required = new Set<ExtensionPermission>(["storage.local"]);
      if (contributes.messageActions) required.add("mail.readSelectedSubject");
      for (const tool of contributes.tools ?? []) required.add(toolPermission(tool));
      return (
        (required.size === permissions.length &&
          permissions.every((permission) => required.has(permission))) || [
          {
            path: ["permissions"],
            issue: "Request exactly the permissions needed by the contributions.",
          },
        ]
      );
    }),
  )
  .check(
    S.makeFilter(
      ({ contributes }) =>
        !!(
          contributes.modules ||
          contributes.commands ||
          contributes.tools ||
          contributes.messageActions
        ) || [
          { path: ["contributes"], issue: "Provide a module, command, tool or message action." },
        ],
    ),
  );

export type ExtensionManifest = typeof manifest.Type;

const decodeManifest = S.decodeUnknownSync(manifest, {
  onExcessProperty: "error",
});
export function defineExtension(input: ExtensionManifest): ExtensionManifest {
  return decodeManifest(input);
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
