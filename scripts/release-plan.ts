#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { parseArgs } from "node:util";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");

export const APPS = ["desktop", "iphone", "agents", "servers"] as const;
export type App = (typeof APPS)[number];

const NAMES: Record<App, string> = {
  desktop: "Mac, Linux and web",
  iphone: "Otter Mail for iPhone",
  agents: "Otter Agents for iPhone",
  servers: "The servers",
};

// Both the release planner and CI run before installation. Read workspace links without
// loading any extension code. A nested gateway package belongs to its own host.
type Workspace = {
  name: string;
  root: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  exports?: Record<string, unknown>;
};

// This runs before CI installs dependencies.
function isPackage(value: unknown): value is Omit<Workspace, "root"> {
  if (!value || typeof value !== "object" || !("name" in value) || typeof value.name !== "string")
    return false;
  for (const key of ["dependencies", "devDependencies", "exports"]) {
    const fields: unknown = Reflect.get(value, key);
    if (
      fields !== undefined &&
      (!fields ||
        typeof fields !== "object" ||
        Array.isArray(fields) ||
        (key !== "exports" && Object.values(fields).some((v) => typeof v !== "string")))
    )
      return false;
  }
  return true;
}
const packages = new Map<string, Workspace>();
for (const file of NodeFS.globSync(
  ["apps/*/package.json", "packages/*/package.json", "extensions/*/package.json"],
  { cwd: repoRoot },
)) {
  const pkg: unknown = JSON.parse(NodeFS.readFileSync(NodePath.join(repoRoot, file), "utf8"));
  if (!isPackage(pkg)) throw new Error("Invalid workspace package " + file);
  packages.set(pkg.name, { ...pkg, root: NodePath.dirname(file) + "/" });
}

type Scope = "all" | "phone" | "relay";
type Part = "bundle" | "core" | "client";

const isExtension = (pkg: Workspace | undefined) => !!pkg?.root.startsWith("extensions/");

const hasClient = (pkg: Workspace) =>
  Object.keys(pkg.exports ?? {}).some(
    (entry) => entry.startsWith("./client/") || entry === "./client",
  );

function staysOut(pkg: Workspace, part: Part, scope: Scope): boolean {
  if (scope === "relay") return isExtension(pkg);
  if (scope !== "phone") return false;
  return pkg.name === "@otter/ui" || (part === "client" && isExtension(pkg) && !hasClient(pkg));
}

function pathsOf(pkg: Workspace, part: Part, scope: Scope): string[] {
  if (scope !== "phone" || !isExtension(pkg)) return [pkg.root];
  const parts = part === "bundle" ? ["core/", "client/", "mobile/"] : [`${part}/`];
  return [...parts, "shared/", "manifest.ts", "package.json"].map((path) => pkg.root + path);
}

function partPhoneTakes(pkg: Workspace, part: Part, dependency: string): Part | null {
  if (!isExtension(packages.get(dependency))) return "bundle";
  if (!isExtension(pkg)) return "core";
  return part === "core" ? null : "client";
}

const workspaceLinks = (dependencies: Record<string, string> = {}) =>
  Object.keys(dependencies).filter((name) => dependencies[name]!.startsWith("workspace:"));

function inputs(roots: string[], scope: Scope = "all") {
  const paths = new Set<string>();
  const visited = new Set<string>();
  function visit(name: string, part: Part) {
    const pkg = packages.get(name);
    if (!pkg) throw new Error("Missing workspace dependency " + name);
    const key = name + ":" + part;
    if (visited.has(key)) return;
    visited.add(key);
    if (staysOut(pkg, part, scope)) return;
    for (const path of pathsOf(pkg, part, scope)) paths.add(path);
    const isRoot = roots.includes(name);
    const bundled = isRoot ? { ...pkg.dependencies, ...pkg.devDependencies } : pkg.dependencies;
    for (const dependency of workspaceLinks(bundled)) {
      const takesWhole = scope !== "phone" || isRoot;
      const taken = takesWhole ? "bundle" : partPhoneTakes(pkg, part, dependency);
      if (taken) visit(dependency, taken);
    }
  }
  for (const name of roots) visit(name, "bundle");
  return [...paths];
}

const DESKTOP = inputs(["@otter/otter-desktop", "@otter/otter-web", "@otter/otter-web-server"]);
const PHONES = {
  iphone: inputs(["@otter/otter-mail-mobile"], "phone"),
  agents: inputs(["@otter/otter-agents-mobile"], "phone"),
};
const PHONE_BUILD = [
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "patches/",
  "scripts/ios-runtime.ts",
  "scripts/release-ios.ts",
];
const RELEASE_EXCLUDES = [
  "skills/",
  "docs/",
  "examples/",
  "changelog/",
  ".github/",
  ".agents/",
  "scripts/gateway-companions.test.ts",
  "scripts/agents-server.ts",
  "scripts/agents-server/",
  "scripts/health.test.ts",
  "scripts/hotspots.ts",
  "scripts/unrun-effects.ts",
  "knip.jsonc",
  ".jscpd.json",
];
const GATEWAY = /^extensions\/[^/]+\/gateway\//;
const README = /(^|\/)README\.md$/;
const within = (file: string, paths: readonly string[]) =>
  paths.some((path) => (path.endsWith("/") ? file.startsWith(path) : file === path));

export function ships(app: App, files: readonly string[]): boolean {
  return files.some((file) => {
    if (README.test(file) || GATEWAY.test(file) || within(file, RELEASE_EXCLUDES)) return false;
    if (app === "servers") return within(file, SERVERS);
    if (app !== "desktop") return within(file, PHONES[app]) || within(file, PHONE_BUILD);
    if (/^extensions\/[^/]+\/mobile\//.test(file)) return false;
    return !/^(?:apps|packages|extensions)\//.test(file) || within(file, DESKTOP);
  });
}

// The relay imports the Mail package's IMAP entry point and its shared protocol helpers.
export const RELAY_INPUTS = [
  ...inputs(["@otter/otter-server", "@otter/runtime"], "relay"),
  "extensions/mail/package.json",
  "extensions/mail/core/protocols/",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "patches/",
  "tsconfig.base.json",
];

const SERVERS = [
  ...RELAY_INPUTS,
  ...inputs([
    "@otter/otter-accounts-server",
    "@otter/otter-drive-server",
    "@otter/otter-accounting-server",
  ]),
];

export function ciPlan(files: readonly string[] | null) {
  const match = (pattern: RegExp) => files === null || files.some((file) => pattern.test(file));
  const rootConfig = match(
    /^(?:package\.json$|pnpm-(lock|workspace)\.yaml$|patches\/|tsconfig.*\.json$|vite\.config\.|scripts\/release-plan\.ts$|\.github\/(?:actions\/setup\/|workflows\/(?:ci|checks)\.yml$))/,
  );
  const source = files?.filter((file) => !GATEWAY.test(file) && !README.test(file)) ?? [];
  const changed = (paths: string[]) => rootConfig || source.some((file) => within(file, paths));
  const accounts = "@otter/otter-accounts-server";
  const builds: string[] = [];
  const desktop = source.filter((file) => !file.startsWith("native/"));
  if (rootConfig || ships("desktop", desktop))
    builds.push("@otter/otter-desktop", "@otter/otter-web");
  for (const name of [
    "@otter/otter-drive-server",
    "otterdrive",
    accounts,
    "@otter/otter-accounting-server",
  ]) {
    if (changed(inputs([name]))) builds.push(name);
  }
  // The changelog site reads the desktop version to decide which entries to show.
  if (changed([...inputs(["@otter/website"]), "changelog/", "apps/otter-desktop/package.json"]))
    builds.push("@otter/website");
  return {
    code:
      files === null ||
      files.some((f) => !README.test(f) && !/^(docs\/|changelog\/|\.agents\/)/.test(f)),
    build_filters: builds.map((name) => "--filter " + name).join(" "),
    core: changed(inputs(["@otter/core", "@otter/extension-mail"])),
    relay: changed(RELAY_INPUTS),
    accounts: changed(inputs([accounts])),
    mobile_licenses:
      rootConfig ||
      ships("iphone", source) ||
      ships("agents", source) ||
      match(
        /^(third-party-licenses|scripts\/(export-mobile-licenses|lib\/third-party-licenses)\.ts$)/,
      ),
    translator: match(
      /^(native\/translator\/|\.github\/actions\/select-xcode\/|\.github\/workflows\/ci\.yml$)/,
    ),
    hermes:
      rootConfig ||
      match(
        /^(extensions\/hermes\/|extensions\/agents\/(?:client|core|shared)\/|packages\/contracts\/|scripts\/gateway-companions\.test\.ts$)/,
      ),
    package: match(
      /^(scripts\/(build-desktop-artifact|build-translator|build-addon|notarize-mac|upload-sourcemaps)\.ts$|native\/|apps\/otter-desktop\/(package\.json$|resources\/)|\.github\/actions\/(select-xcode|setup)\/|\.github\/workflows\/ci\.yml$)/,
    ),
  };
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
    // It ships a commit a nightly already shipped, servers included.
    return { desktop: true, iphone: false, agents: false, servers: false };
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
  // An app never ships ahead of the servers it talks to, whichever was asked for.
  const servers = request.changed("servers");
  return {
    desktop: chosen("desktop"),
    iphone: chosen("iphone"),
    agents: chosen("agents"),
    servers: chosen("servers") || servers === null || ships("servers", servers),
  };
}

const lines = (text: string) => text.split("\n").filter(Boolean);

export const TAGS: Record<Exclude<App, "servers">, readonly string[]> = {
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
  if (app === "servers") {
    if (!exec(["tag", "--list", "servers-live"])) return null;
    return lines(exec(["diff", "--name-only", "--no-renames", "servers-live", "HEAD"]));
  }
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
      "ci-files": { type: "string" },
    },
  });
  if (values["ci-files"]) {
    const files: unknown = JSON.parse(NodeFS.readFileSync(values["ci-files"], "utf8"));
    const unknown = files === null;
    if (!unknown && (!Array.isArray(files) || files.some((file) => typeof file !== "string")))
      throw new Error("Invalid CI file list.");
    const outputs = Object.entries(ciPlan(unknown ? null : files))
      .map(([key, value]) => key + "=" + value)
      .join("\n");
    console.log(outputs);
    if (values["github-output"] && process.env.GITHUB_OUTPUT)
      NodeFS.appendFileSync(process.env.GITHUB_OUTPUT, outputs + "\n");
    return;
  }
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
