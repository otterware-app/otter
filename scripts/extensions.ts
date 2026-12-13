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

export function validate(packages: Package[]) {
  const names = new Set<string>();
  const modules = new Set<string>();
  const slots = new Set<string>();
  for (const { name, manifest, exports } of packages) {
    if (names.has(manifest.id)) throw new Error("Duplicate extension " + manifest.id);
    names.add(manifest.id);
    if (name !== "@otter/extension-" + manifest.id) throw new Error(name + " needs a matching id.");
    if (!exports["./manifest"]) throw new Error(name + " needs a manifest export.");
    const contributions = manifest.contributes;
    const backend =
      contributions.agentTypes || contributions.connectionProviders || contributions.tools;
    if (backend?.length && !exports["./core"]) {
      if (!exports["./desktop"])
        throw new Error(
          name +
            (contributions.agentTypes?.length
              ? " needs an agent implementation."
              : " needs a backend implementation."),
        );
      if (runsOn(manifest, "web") || runsOn(manifest, "ios"))
        throw new Error(name + " needs a ./core implementation for web or iOS.");
    }
    const views = [
      "commands",
      "messageCards",
      "messageActions",
      "messageBodies",
      "search",
      "settings",
    ] as const;
    if (
      views.some((key) => contributions[key]?.length) &&
      !exports["./ui"] &&
      (runsOn(manifest, "mac") || runsOn(manifest, "linux") || runsOn(manifest, "web"))
    )
      throw new Error(name + " needs a ./ui implementation.");
    for (const { id } of manifest.contributes.modules ?? []) {
      if (!exports["./ui"]) throw new Error(name + " needs a module UI.");
      if (modules.has(id)) throw new Error("Duplicate module " + id);
      modules.add(id);
    }
    for (const slot of [
      "agentTypes",
      "connectionProviders",
      "commands",
      "tools",
      "messageActions",
      "messageCards",
      "messageBodies",
      "search",
    ] as const) {
      for (const { id } of manifest.contributes[slot] ?? []) {
        if (slot === "tools" && id.startsWith("ext_")) throw new Error("Reserved tool name " + id);
        if (slot === "connectionProviders" && ["google", "microsoft", "imap"].includes(id))
          throw new Error("Reserved connection provider " + id);
        const key = slot + ":" + id;
        if (slots.has(key)) throw new Error("Duplicate contribution " + key);
        slots.add(key);
      }
    }
  }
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
