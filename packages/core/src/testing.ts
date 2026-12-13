export * as accountStore from "@otter/runtime/connections/account-store";
export * as mailStore from "@otter/extension-mail/core/storage/mail-store";
export { bindAccountEvents } from "@otter/runtime/account-copy";
export { setPlatform, type Platform } from "@otter/runtime/platform";
export { drainWrites, writesUnderway } from "@otter/runtime/writes";

export async function workspaceToolNames() {
  const sources = await Promise.all([
    import("@otter/extension-mail/manifest"),
    import("@otter/extension-calendar/manifest"),
    import("@otter/extension-browser/manifest"),
  ]);
  return sources.flatMap(({ manifest }) => (manifest.contributes.tools ?? []).map(({ id }) => id));
}
