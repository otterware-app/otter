// @ts-check
// What decides whether a change needs a new build or ships as an update (scripts/ios-runtime.ts).
// Expo's fingerprint leaves out what this app puts into its native project itself: the
// notification extension (@bacons/apple-targets), the App Intents the shortcuts plugin adds to
// the app's target, the agents' marks the notifications plugin
// copies into the asset catalog, react-native-enriched-markdown's build flags, and the patches
// pnpm applies to native packages.

const { "enriched-markdown": markdown } = require("./package.json");

const { readdirSync } = require("node:fs");
const { join } = require("node:path");

/** @type {import('expo/fingerprint').Config} */
module.exports = {
  // Expo's balanced preset, and `extra` too: what's there (the PostHog key) is read by JavaScript,
  // which an update carries, never by native code.
  sourceSkips: [
    "PackageJsonAndroidAndIosScriptsIfNotContainRun",
    "ExpoConfigVersions",
    "ExpoConfigRuntimeVersionIfString",
    "EasJson",
    "Easignore",
    "AutolinkingConfigPaths",
    "ExpoConfigExtraSection",
  ],
  extraSources: [
    { type: "dir", filePath: "targets", reasons: ["appleTargets"] },
    { type: "dir", filePath: "shortcuts", reasons: ["appIntents"] },
    ...["AgentOpenClaw", "AgentHermes", "AgentVarys"].map((mark) => ({
      type: /** @type {const} */ ("dir"),
      filePath: `assets/${mark}.imageset`,
      reasons: ["agentNotificationMarks"],
    })),
    {
      type: "contents",
      id: "enrichedMarkdownFlags",
      contents: JSON.stringify(markdown),
      reasons: ["enrichedMarkdownFlags"],
    },
    // better-auth's patch is the servers' (otter-server, otter-accounts-server), never the phone's.
    ...readdirSync(join(__dirname, "../../patches"))
      .filter((patch) => !patch.startsWith("@better-auth__"))
      .map((patch) => ({
        type: /** @type {const} */ ("file"),
        filePath: `../../patches/${patch}`,
        reasons: ["pnpmPatches"],
      })),
  ],
};
