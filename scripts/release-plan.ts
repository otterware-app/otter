#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { parseArgs } from "node:util";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");

export const APPS = ["desktop", "iphone", "agents"] as const;
export type App = (typeof APPS)[number];

const NAMES: Record<App, string> = {
  desktop: "Mac, Linux and web",
  iphone: "Otter Mail for iPhone",
  agents: "Otter Agents for iPhone",
};

const NOT_DESKTOP = [
  "apps/otter-agents-mobile/",
  "apps/otter-mail-mobile/",
  "apps/otter-drive-server/",
  "apps/otter-drive-cli/",
  "apps/otter-accounts-server/",
  "apps/otter-accounting-server/",
  "apps/otter-server/",
  "apps/website/",
  "packages/mobile/",
  "packages/ui-native/",
  "skills/",
  "docs/",
  "changelog/",
  ".github/",
  ".agents/",
];
// The release job runs before pnpm install. Read the same package dependencies
// the registry generator uses, without loading the extensions or their SDKs.
function mobileInputs(app: string) {
  const directory = `apps/${app}/`;
  const manifest = NodeFS.readFileSync(NodePath.join(repoRoot, directory, "package.json"), "utf8");
  const dependencies = Object.keys(JSON.parse(manifest).dependencies);
  const prefix = "@otter/extension-";
  const extensions = dependencies.flatMap((name) => {
    if (!name.startsWith(prefix)) return [];
    const base = `extensions/${name.slice(prefix.length)}/`;
    return ["core/", "mobile/", "shared/", "manifest.ts", "package.json"].map(
      (part) => base + part,
    );
  });
  return [
    directory,
    "packages/client/",
    "packages/contracts/",
    "packages/core/",
    "packages/mobile/",
    "packages/shared/",
    "packages/ui-native/",
    ...extensions,
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "patches/",
    "scripts/ios-runtime.ts",
    "scripts/release-ios.ts",
  ];
}
const IPHONE = mobileInputs("otter-mail-mobile");
const AGENTS = mobileInputs("otter-agents-mobile");

const within = (file: string, paths: readonly string[]) =>
  paths.some((path) => (path.endsWith("/") ? file.startsWith(path) : file === path));

const MOBILE_HALF = /^extensions\/[^/]+\/mobile\//;

const README = /(^|\/)README\.md$/;

export function ships(app: App, files: readonly string[]): boolean {
  const built = files.filter((file) => !README.test(file));
  if (app === "desktop")
    return built.some((file) => !within(file, NOT_DESKTOP) && !MOBILE_HALF.test(file));
  return built.some((file) => within(file, app === "iphone" ? IPHONE : AGENTS));
}

export interface Request {
  /** A stable release (a `vX.Y.Z` tag, or a run by hand with channel=stable) is the desktop app's. */
  readonly channel: "nightly" | "stable";
  /** "auto": the apps with changes. An app's name, or "all": those, whatever changed. */
  readonly apps: string;
  /** An exact version, which only one release can take. */
  readonly version?: string;
  /** The files changed for an app, or null when there is nothing to compare with. */
  readonly changed: (app: App) => readonly string[] | null;
}

export function plan(request: Request): Record<App, boolean> {
  const { channel, apps } = request;
  if (apps !== "auto" && apps !== "all" && !APPS.includes(apps as App)) {
    throw new Error(`Unknown apps: ${apps} (auto, all, ${APPS.join(", ")}).`);
  }
  if (channel === "stable") {
    if (apps !== "auto" && apps !== "desktop") {
      throw new Error(`A stable release is the ${NAMES.desktop} app's; drop apps=${apps}.`);
    }
    return { desktop: true, iphone: false, agents: false };
  }
  if (request.version && apps !== "iphone" && apps !== "agents") {
    throw new Error(
      "A version names one release: use it with channel=stable, apps=iphone or apps=agents.",
    );
  }
  const chosen = (app: App) => {
    if (apps === "all" || apps === app) return true;
    if (apps !== "auto") return false;
    const files = request.changed(app);
    return files === null || ships(app, files);
  };
  return { desktop: chosen("desktop"), iphone: chosen("iphone"), agents: chosen("agents") };
}

const lines = (text: string) => text.split("\n").filter(Boolean);

export const TAGS: Record<App, readonly string[]> = {
  desktop: ["v*-nightly.*"],
  iphone: ["ios-v*", "ios-update-*"],
  agents: ["ios-agents-v*", "ios-agents-update-*"],
};

export function unreleasedLogArgs(patterns: readonly string[]): string[] {
  return [
    "log",
    "--no-merges",
    "--invert-grep",
    "--grep=^chore(release): ",
    "--format=",
    "--name-only",
    "--no-renames",
    "HEAD",
    "--not",
    ...patterns.map((pattern) => `--tags=${pattern}`),
  ];
}

export function unreleased(app: App, cwd = repoRoot): string[] | null {
  const exec = (args: readonly string[]) =>
    NodeChildProcess.execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const hasTag = TAGS[app].some(
    (pattern) => lines(exec(["tag", "--list", pattern, "--merged", "HEAD"])).length > 0,
  );
  if (!hasTag) return null;
  return lines(exec(unreleasedLogArgs(TAGS[app])));
}

function main(): void {
  const { values } = parseArgs({
    options: {
      channel: { type: "string", default: "nightly" },
      apps: { type: "string", default: "auto" },
      version: { type: "string", default: "" },
      "github-output": { type: "boolean", default: false },
    },
  });
  if (values.channel !== "nightly" && values.channel !== "stable") {
    throw new Error(`Unknown release channel: ${values.channel}`);
  }
  const apps = values.apps.trim() || "auto";
  const release = plan({
    channel: values.channel,
    apps,
    version: values.version.trim(),
    changed: (app) => unreleased(app),
  });

  const why =
    values.channel === "stable"
      ? "a stable release"
      : apps !== "auto"
        ? `apps=${apps}`
        : "what changed since each app's last release";
  const summary = [
    `Releasing by ${why}:`,
    ...APPS.map((app) => `- ${NAMES[app]}: ${release[app] ? "yes" : "no"}`),
  ].join("\n");
  console.log(summary);
  if (values["github-output"]) {
    const { GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
    const outputs = APPS.map((app) => `${app}=${release[app]}`).join("\n");
    if (GITHUB_OUTPUT) NodeFS.appendFileSync(GITHUB_OUTPUT, `${outputs}\n`);
    if (GITHUB_STEP_SUMMARY) NodeFS.appendFileSync(GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
}

if (import.meta.main) main();
