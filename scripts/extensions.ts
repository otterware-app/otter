import { readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { format } from "vite-plus/fmt";
import {
  extensionManifest,
  runsOn,
  type ExtensionManifest,
} from "../packages/contracts/src/extensions.ts";

type Contribution = "core" | "ui" | "mobile" | "desktop";
type Package = {
  name: string;
  manifest: ExtensionManifest;
  exports: Record<string, string>;
};

const root = join(import.meta.dirname, "..");
const read = (file: string) => JSON.parse(readFileSync(join(root, file), "utf8"));
const destinations = [
  ["otter-desktop", "extensions.ts", "desktopExtensions", "desktop"],
  ["otter-web", "web/extensions.ts", "webExtensions", "core"],
  ["otter-web", "main/extensions/builtins.ts", "EXTENSIONS", "ui"],
  ["otter-agents-mobile", "extensions.ts", "mobileExtensions", "core"],
  ["otter-agents-mobile", "agents/builtins.ts", "EXTENSIONS", "mobile"],
  ["otter-mail-mobile", "extensions.ts", "mobileExtensions", "core"],
] as const;

const VIEWS = [
  "commands",
  "messageCards",
  "messageActions",
  "messageBodies",
  "search",
  "settings",
] as const;
const SLOTS = [
  "agentTypes",
  "connectionProviders",
  "commands",
  "tools",
  "messageActions",
  "messageCards",
  "messageBodies",
  "search",
] as const;
const APP_CONNECTION_PROVIDERS = new Set(["google", "microsoft", "imap"]);

export function validate(packages: Package[]) {
  const extensions = uniqueIds("extension ");
  const modules = uniqueIds("module ");
  const contributions = uniqueIds("contribution ");
  for (const pkg of packages) {
    const { name, manifest, exports } = pkg;
    extensions.claim(manifest.id);
    if (name !== "@otter/extension-" + manifest.id) throw new Error(name + " needs a matching id.");
    if (!exports["./manifest"]) throw new Error(name + " needs a manifest export.");
    validateBackend(pkg);
    validateViews(pkg);
    for (const { id } of manifest.contributes.modules ?? []) {
      if (!exports["./ui"]) throw new Error(name + " needs a module UI.");
      modules.claim(id);
    }
    for (const slot of SLOTS)
      for (const { id } of manifest.contributes[slot] ?? []) {
        validateNotReserved(slot, id);
        contributions.claim(slot + ":" + id);
      }
  }
}

function uniqueIds(kind: string) {
  const claimed = new Set<string>();
  return {
    claim(id: string) {
      if (claimed.has(id)) throw new Error("Duplicate " + kind + id);
      claimed.add(id);
    },
  };
}

function validateNotReserved(slot: (typeof SLOTS)[number], id: string) {
  if (slot === "tools" && id.startsWith("ext_")) throw new Error("Reserved tool name " + id);
  if (slot === "connectionProviders" && APP_CONNECTION_PROVIDERS.has(id))
    throw new Error("Reserved connection provider " + id);
}

function validateBackend({ name, manifest, exports }: Package) {
  const { agentTypes, connectionProviders, tools } = manifest.contributes;
  const needsBackend = [agentTypes, connectionProviders, tools].some((list) => list?.length);
  if (!needsBackend || exports["./core"]) return;
  if (!exports["./desktop"]) {
    const kind = agentTypes?.length ? "an agent" : "a backend";
    throw new Error(`${name} needs ${kind} implementation.`);
  }
  if (runsOn(manifest, "web") || runsOn(manifest, "ios"))
    throw new Error(name + " needs a ./core implementation for web or iOS.");
}

function validateViews({ name, manifest, exports }: Package) {
  const hasViews = VIEWS.some((view) => manifest.contributes[view]?.length);
  const showsViews = (["mac", "linux", "web"] as const).some((host) => runsOn(manifest, host));
  if (hasViews && showsViews && !exports["./ui"])
    throw new Error(name + " needs a ./ui implementation.");
}

export function validateExports(directory: string, exports: Record<string, string>) {
  if (!exports || typeof exports !== "object" || Array.isArray(exports))
    throw new Error(directory + " needs an exports map.");
  const base = realpathSync(directory);
  for (const key of ["./core", "./ui", "./desktop", "./mobile", "./manifest", "./fake"]) {
    if (!Object.hasOwn(exports, key)) continue;
    const file = exports[key];
    const invalid = () =>
      new Error(directory + " must export " + key + " from a file in its package.");
    if (
      typeof file !== "string" ||
      !file.startsWith("./") ||
      file.includes("\\") ||
      file
        .slice(2)
        .split("/")
        .some((part) => ["", ".", "..", "node_modules"].includes(part))
    )
      throw invalid();
    const target = join(base, file);
    if (
      !statSync(target, { throwIfNoEntry: false })?.isFile() ||
      !realpathSync(target).startsWith(base + sep)
    )
      throw invalid();
  }
}

function discover(): Package[] {
  const found: Package[] = [];
  for (const dir of readdirSync(join(root, "extensions"), { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name === "node_modules" || dir.name.startsWith(".")) continue;
    const directory = join("extensions", dir.name);
    const pkg = read(join(directory, "package.json"));
    const manifest = extensionManifest(pkg);
    if (manifest.id !== dir.name) throw new Error("Unexpected extension directory " + directory);
    validateExports(join(root, directory), pkg.exports);
    found.push({ name: pkg.name, manifest, exports: pkg.exports });
  }
  validate(found);
  return found.sort(
    (a, b) =>
      (a.manifest.order ?? 1000) - (b.manifest.order ?? 1000) || a.name.localeCompare(b.name),
  );
}

export function entry(pkg: Package, app: string, role: Contribution, dependencies: Set<string>) {
  const { manifest, exports, name } = pkg;
  const phone = app.endsWith("-mobile");
  if (phone && !dependencies.has(name)) return;
  if (role === "desktop" && !runsOn(manifest, "mac") && !runsOn(manifest, "linux")) return;
  if (role === "core" && !runsOn(manifest, phone ? "ios" : "web")) return;
  // A phone can still render the icon for a chat made by a desktop agent.
  const part = role === "desktop" && !exports["./desktop"] ? "core" : role;
  if (!exports["./" + part]) return;
  if (!dependencies.has(name)) throw new Error(app + " must depend on " + name);
  return {
    name,
    part,
    identifier: "ext_" + manifest.id.replaceAll("-", "_"),
  };
}

export async function registries() {
  const packages = discover();
  const files = new Map<string, string>();
  for (const [app, file, variable, role] of destinations) {
    const directory = join("apps", app);
    const dependencies = new Set(Object.keys(read(join(directory, "package.json")).dependencies));
    const entries = packages.flatMap((pkg) => entry(pkg, app, role, dependencies) ?? []);
    const type =
      role === "ui" ? "UiExtension" : role === "mobile" ? "MobileExtension" : "CoreExtension";
    const source =
      role === "ui" ? "./types" : role === "mobile" ? "@otter/mobile/extension-kit" : "@otter/core";
    const imports = entries.map(
      ({ name, part, identifier }) => "import " + identifier + ' from "' + name + "/" + part + '";',
    );
    imports.push("import type { " + type + ' } from "' + source + '";');
    if (role === "desktop")
      imports.push(
        'import { runsOn } from "@otter/contracts/extensions";',
        'import { backendOS } from "./os/backend.ts";',
      );
    const items = entries.map((e) => e.identifier);
    const body = [
      "// Generated by pnpm extensions:sync.",
      ...imports,
      "",
      "export const " + variable + ": readonly " + type + "[] = [",
      ...items.map((name) => "  " + name + ","),
      role === "desktop" ? "].filter((e) => runsOn(e.manifest, backendOS.platform));" : "];",
      "",
    ].join("\n");
    const path = join(root, directory, "src", file);
    const { code, errors } = await format(path, body);
    if (errors.length) throw new Error("Cannot generate " + path);
    files.set(path, code);
  }
  return files;
}

if (import.meta.main) {
  for (const [file, source] of await registries()) writeFileSync(file, source);
}
