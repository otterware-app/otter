#!/usr/bin/env node
import * as S from "effect/Schema";

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { parseArgs } from "node:util";

import { buildEnv as appEnv } from "../apps/otter-desktop/build-env.ts";
import { ADDONS, addonPath, buildAddon } from "./build-addon.ts";
import { buildTranslator, findTranslatorBinary, repoRoot } from "./build-translator.ts";
import { SENTRY_PROJECTS, uploadSourcemaps } from "./upload-sourcemaps.ts";
import { isNightlyVersion } from "../packages/shared/src/release-channel.ts";

const APP_ID = "dev.otterware.mail";
const TEAM_ID = "838JVGY7W4";
const PRODUCT_NAME = "Otter";
const MAC_BUNDLE_NAME = "Otter Mail";
const LINUX_NAME = "otter-mail";
const AUTHOR = "Christophe Kafrouni";
const MAINTAINER = `${AUTHOR} <chris.kafrouni@gmail.com>`;
const DEFAULT_UPDATE_REPOSITORY = "otterware-app/otter";

const desktopDir = NodePath.join(repoRoot, "apps", "otter-desktop");
const webDir = NodePath.join(repoRoot, "apps", "otter-web");
const vpBin = NodePath.join(repoRoot, "node_modules", ".bin", "vp");
const electronBuilderBin = NodePath.join(desktopDir, "node_modules", ".bin", "electron-builder");
const NOTICES = ["LICENSE", "THIRD_PARTY_NOTICES.md"];
const NOTARIZE_HOOK = NodePath.join(repoRoot, "scripts", "notarize-mac.ts");

const HELP = `Usage: node scripts/build-desktop-artifact.ts [options]

Options:
  --platform mac|linux      Target platform. Default: mac. Build each on its own OS.
  --target dmg|zip|deb      Installer target. mac: dmg (default) or zip; a zip is
                            always built too (auto-update needs it). linux: deb.
  --arch arm64|x64          Target architecture. mac: arm64 (Apple Silicon only).
                            linux: x64 (default) or arm64.
  --build-version <v>       App version. Default: apps/otter-desktop/package.json version.
  --output-dir <dir>        Where artifacts are copied. Default: release/.
  --skip-build              Reuse existing apps/otter-web/dist, apps/otter-desktop/dist-electron
                            and translator builds.
  --keep-stage              Keep the temporary staging directory.
  --signed                  macOS: sign with Developer ID (CSC_LINK and CSC_KEY_PASSWORD, or
                            CSC_NAME for an identity in the keychain) and
                            notarize (APPLE_API_KEY, APPLE_API_KEY_ID,
                            APPLE_API_ISSUER). Unsigned builds are ad hoc.
  --skip-notarize           With --signed: sign only, for a local test build.
  --verbose                 Print electron-builder debug output.
  -h, --help                Show this help.

Environment:
  OTTER_UPDATE_REPOSITORY  owner/repo for the GitHub update feed
                                (falls back to GITHUB_REPOSITORY, then
                                ${DEFAULT_UPDATE_REPOSITORY}).
  OTTER_UPDATE_URL         Update feed URL instead of GitHub Releases, for
                                testing the updater against a local server.
  OTTER_MAC_PROVISIONING_PROFILE
                           With --signed: the Developer ID provisioning profile
                                to embed, which grants communication notifications.
`;

interface Options {
  readonly platform: "mac" | "linux";
  readonly target: string;
  readonly arch: "arm64" | "x64";
  readonly version: string;
  readonly outputDir: string;
  readonly skipBuild: boolean;
  readonly keepStage: boolean;
  readonly signed: boolean;
  readonly skipNotarize: boolean;
  readonly verbose: boolean;
}

const readPackage = S.decodeUnknownSync(
  S.fromJsonString(S.Struct({ version: S.String, description: S.optional(S.String) })),
);
function packageInfo(path: string) {
  return readPackage(NodeFS.readFileSync(path, "utf8"));
}
function log(message: string): void {
  console.log(`[desktop-artifact] ${message}`);
}

function fail(message: string): never {
  console.error(`[desktop-artifact] ${message}`);
  process.exit(1);
}

export function parseOptions(argv: readonly string[]): Options | null {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      platform: { type: "string", default: "mac" },
      target: { type: "string" },
      arch: { type: "string" },
      "build-version": { type: "string" },
      "output-dir": { type: "string", default: "release" },
      "skip-build": { type: "boolean", default: false },
      "keep-stage": { type: "boolean", default: false },
      signed: { type: "boolean", default: false },
      "skip-notarize": { type: "boolean", default: false },
      verbose: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return null;

  const platform = values.platform;
  if (platform !== "mac" && platform !== "linux") {
    throw new Error(`Unsupported --platform "${platform}". Use "mac" or "linux".`);
  }
  const target = values.target ?? (platform === "mac" ? "dmg" : "deb");
  const arch = values.arch ?? (platform === "mac" ? "arm64" : "x64");
  if (platform === "mac") {
    if (target !== "dmg" && target !== "zip") {
      throw new Error(`Unsupported --target "${target}" for mac. Use "dmg" (or "zip").`);
    }
    if (arch !== "arm64") {
      throw new Error(
        `Unsupported --arch "${arch}" for mac. Only Apple Silicon (arm64) is supported.`,
      );
    }
  } else {
    if (target !== "deb") throw new Error(`Unsupported --target "${target}" for linux. Use "deb".`);
    if (arch !== "x64" && arch !== "arm64") {
      throw new Error(`Unsupported --arch "${arch}" for linux. Use "x64" or "arm64".`);
    }
    if (values.signed) throw new Error("--signed is for macOS builds.");
  }
  const version =
    values["build-version"]?.trim().replace(/^v/, "") ||
    packageInfo(NodePath.join(desktopDir, "package.json")).version;
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Invalid --build-version "${version}". Expected semver like 1.2.3.`);
  }

  return {
    platform,
    target,
    arch,
    version,
    outputDir: NodePath.resolve(repoRoot, values["output-dir"]),
    skipBuild: values["skip-build"],
    keepStage: values["keep-stage"],
    signed: values.signed,
    skipNotarize: values["skip-notarize"],
    verbose: values.verbose,
  };
}

export function resolvePublishConfig(version: string, env: NodeJS.ProcessEnv) {
  const nightly = isNightlyVersion(version);
  if (version.includes("-") && !nightly) return undefined;
  // Testing the updater against a local feed (a folder of release artifacts
  // served over http) instead of GitHub Releases.
  const url = env.OTTER_UPDATE_URL?.trim();
  if (url) return { provider: "generic", url, channel: nightly ? "nightly" : "latest" };
  const repository =
    env.OTTER_UPDATE_REPOSITORY?.trim() ||
    env.GITHUB_REPOSITORY?.trim() ||
    DEFAULT_UPDATE_REPOSITORY;
  const [owner, repo, ...rest] = repository.split("/");
  if (!owner || !repo || rest.length > 0) {
    throw new Error(`Update repository must look like owner/repo; received "${repository}".`);
  }
  return {
    provider: "github",
    owner,
    repo,
    releaseType: nightly ? "prerelease" : "release",
    channel: nightly ? "nightly" : "latest",
  };
}

// Restricted: macOS kills the app at launch unless an embedded provisioning profile grants it,
// and the helpers (their own bundle ids, no profile) must not carry it.
const COMMUNICATION_ENTITLEMENT = `  <key>com.apple.application-identifier</key>
  <string>${TEAM_ID}.${APP_ID}</string>
  <key>com.apple.developer.team-identifier</key>
  <string>${TEAM_ID}</string>
  <key>com.apple.developer.usernotifications.communication</key>
  <true/>
`;

const entitlements = (extra = "") => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${extra}  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.disable-library-validation</key>
  <true/>
  <key>com.apple.security.network.client</key>
  <true/>
  <key>com.apple.security.device.audio-input</key>
  <true/>
  <key>com.apple.security.device.camera</key>
  <true/>
  <key>com.apple.security.personal-information.location</key>
  <true/>
</dict>
</plist>
`;

/**
 * On Linux the product name is the install directory (/opt/otter-mail): a
 * space there breaks xdg-utils, which reads the .desktop file's Exec line
 * (xdg-mime, xdg-open) and would take the app for missing. People still see
 * "Otter": the .desktop entry's Name, and the app names itself (paths.ts).
 */
const productName = (platform: "mac" | "linux") => (platform === "mac" ? PRODUCT_NAME : LINUX_NAME);

export function createBuildConfig(options: {
  platform: "mac" | "linux";
  version: string;
  target: string;
  signed: boolean;
  skipNotarize?: boolean;
  electronVersion: string;
  entitlementsPath: string | undefined;
  entitlementsInheritPath?: string | undefined;
  provisioningProfile?: string | undefined;
  env: NodeJS.ProcessEnv;
}): Record<string, unknown> {
  const publish = resolvePublishConfig(options.version, options.env);
  const icon = isNightlyVersion(options.version) ? "icon-nightly" : "icon";
  const config: Record<string, unknown> = {
    appId: APP_ID,
    productName: productName(options.platform),
    electronVersion: options.electronVersion,
    artifactName: "Otter-${version}-${arch}.${ext}",
    electronLanguages: ["en-US"],
    npmRebuild: false,
    nodeGypRebuild: false,
    files: ["package.json", "dist-electron/**/*", "renderer/**/*", "!**/*.map"],
    directories: { buildResources: "resources", output: "dist" },
    extraResources: [
      { from: `resources/${icon}.png`, to: `${icon}.png` },
      ...NOTICES.map((name) => ({ from: name, to: name })),
    ],
    generateUpdatesFilesForAllChannels: false,
    protocols: [
      { name: "Email", schemes: ["mailto"] },
      { name: PRODUCT_NAME, schemes: ["ottermail"] },
    ],
    mac: {
      // The bundle and its executable keep their name from before the rename to Otter. When an
      // update's executable name differs, Squirrel renames the bundle, then launches its relaunch
      // helper from the old path and fails: the app quits to update and never reopens. That
      // Squirrel is the installed app's, so no later build can fix it. The Dock, Finder and
      // Spotlight still say Otter: a localized display name (InfoPlist.strings), which macOS
      // shows while the file name matches CFBundleDisplayName. The menus use CFBundleName.
      executableName: MAC_BUNDLE_NAME,
      extraResources: [
        { from: "bin/translator", to: "bin/translator" },
        ...ADDONS.map((name) => ({ from: `bin/${name}.node`, to: `bin/${name}.node` })),
        { from: "resources/InfoPlist.strings", to: "en.lproj/InfoPlist.strings" },
      ],
      target: options.target === "dmg" ? ["dmg", "zip"] : ["zip"],
      category: "public.app-category.productivity",
      icon: `${icon}.icns`,
      darkModeSupport: true,
      hardenedRuntime: true,
      extendInfo: {
        LSApplicationCategoryType: "public.app-category.productivity",
        NSUserNotificationAlertStyle: "banner",
        CFBundleDisplayName: MAC_BUNDLE_NAME,
        LSHasLocalizedDisplayName: true,
        NSMicrophoneUsageDescription:
          "Otter listens while you're on a call with your agent, or when a site you allow asks.",
        NSCameraUsageDescription:
          "Sites you allow in Otter's browser use your camera (video calls).",
        NSLocationUsageDescription: "Sites you allow in Otter's browser know your location.",
        NSLocationWhenInUseUsageDescription:
          "Sites you allow in Otter's browser know your location.",
        NSUserActivityTypes: ["INSendMessageIntent"],
      },
      ...(options.signed
        ? {
            entitlements: options.entitlementsPath,
            entitlementsInherit: options.entitlementsInheritPath ?? options.entitlementsPath,
            ...(options.provisioningProfile
              ? { provisioningProfile: options.provisioningProfile }
              : {}),
            notarize: false,
          }
        : {
            // No Developer ID: seal the bundle ad hoc ("-"). Skipping signing
            // (identity: null) would leave Electron's stale signature after
            // electron-builder edits the bundle, which macOS reports as
            // "damaged". Hardened runtime needs a real identity.
            identity: "-",
            hardenedRuntime: false,
            notarize: false,
          }),
    },
    linux: {
      target: ["deb"],
      executableName: LINUX_NAME,
      icon: `${icon}.png`,
      category: "Network;Email;Office",
      synopsis: "Your daily work, with your agents.",
      maintainer: MAINTAINER,
      vendor: "Otterware",
      syncDesktopName: true,
      desktop: {
        entry: {
          Name: PRODUCT_NAME,
          Keywords: "mail;email;gmail;imap;",
        },
      },
    },
    deb: {
      packageName: LINUX_NAME,
      depends: [
        "libgtk-3-0",
        "libnotify4",
        "libnss3",
        "libxss1",
        "libxtst6",
        "xdg-utils",
        "libatspi2.0-0",
        "libuuid1",
        "libsecret-1-0",
      ],
    },
    dmg: {
      title: `${PRODUCT_NAME} ${options.version}`,
      window: { width: 540, height: 380 },
      iconSize: 100,
      contents: [
        { x: 140, y: 190, type: "file" },
        { x: 400, y: 190, type: "link", path: "/Applications" },
      ],
    },
  };
  if (options.platform === "mac" && options.signed && !options.skipNotarize)
    config.afterSign = NOTARIZE_HOOK;
  if (publish) config.publish = [publish];
  return config;
}

function run(
  command: string,
  args: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; label?: string } = {},
): void {
  const label = options.label ?? [command, ...args].join(" ");
  log(`$ ${label}`);
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: options.cwd ?? repoRoot,
    env: options.env ?? process.env,
    stdio: "inherit",
  });
  if (result.error) fail(`${label} could not start: ${result.error.message}`);
  if (result.status !== 0) fail(`${label} failed with exit code ${result.status}.`);
}

// A command alongside what buildAppAndTranslator() does next. Its output goes to a file, shown when it ends: the
// two don't interleave, and buildAppAndTranslator()'s blocking steps can't stall it on a full pipe.
function start(
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; label: string },
): Promise<void> {
  log(`$ ${options.label} (alongside)`);
  const outputPath = NodePath.join(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "otter-mail-build-")),
    "output.log",
  );
  const output = NodeFS.openSync(outputPath, "w");
  const child = NodeChildProcess.spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", output, output],
  });
  return new Promise((resolve) => {
    child.on("error", (error) => fail(`${options.label} could not start: ${error.message}`));
    child.on("close", (status) => {
      NodeFS.closeSync(output);
      log(`${options.label}:`);
      process.stdout.write(NodeFS.readFileSync(outputPath));
      NodeFS.rmSync(NodePath.dirname(outputPath), { recursive: true, force: true });
      if (status !== 0) fail(`${options.label} failed with exit code ${status}.`);
      resolve();
    });
  });
}

function copyDir(from: string, to: string, filter?: (path: string) => boolean): void {
  NodeFS.cpSync(from, to, {
    recursive: true,
    ...(filter ? { filter: (source: string) => filter(source) } : {}),
  });
}

function binaryArchs(path: string): string[] {
  const result = NodeChildProcess.spawnSync("lipo", ["-archs", path], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim().split(/\s+/) : [];
}

function resolveTranslatorBinary(options: Options): string {
  let binary: string | undefined;
  if (options.skipBuild) {
    binary = findTranslatorBinary();
    if (!binary) {
      fail("No translator build found. Run `pnpm build:translator` or drop --skip-build.");
    }
  } else {
    log("Building native/translator (arm64)...");
    try {
      binary = buildTranslator();
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }
  const present = binaryArchs(binary);
  if (present.length !== 1 || present[0] !== "arm64") {
    fail(
      `${binary} must be arm64 only (has ${present.join(", ") || "none"}). ` +
        "Run `pnpm build:translator`.",
    );
  }
  return binary;
}

function readOptions(): Options | null {
  try {
    return parseOptions(process.argv.slice(2));
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
}

function assertCanBuild({ platform, skipBuild }: Options): void {
  if (platform === "mac" && process.platform !== "darwin")
    fail("macOS artifacts must be built on macOS.");
  if (platform === "linux" && process.platform !== "linux")
    fail("Linux artifacts must be built on Linux.");
  const canSignIn = () => appEnv("OTTER_GOOGLE_CLIENT_ID") && appEnv("OTTER_GOOGLE_CLIENT_SECRET");
  if (!skipBuild && !canSignIn()) {
    fail(
      "Set OTTER_GOOGLE_CLIENT_ID and OTTER_GOOGLE_CLIENT_SECRET (the environment or .env.local; " +
        "see .env.example): without them the app can't sign in to Google.",
    );
  }
}

async function buildAppAndTranslator(options: Options): Promise<string | null> {
  if (options.skipBuild) return buildNative(options);
  const env = { ...process.env, OTTER_VERSION: options.version };
  // The renderer is the long build: the main process and the Mac's native helpers build
  // beside it.
  const web = start(vpBin, ["build"], { cwd: webDir, env, label: "(apps/otter-web) vp build" });
  run(vpBin, ["pack"], {
    cwd: desktopDir,
    env,
    label: `(apps/otter-desktop) OTTER_VERSION=${options.version} vp pack`,
  });
  const translatorBinary = buildNative(options);
  await web;
  // Before staging: it writes the debug ids that pair the bundles with their maps.
  uploadSourcemaps(SENTRY_PROJECTS.desktop, [
    NodePath.join(desktopDir, "dist-electron"),
    NodePath.join(webDir, "dist"),
  ]);
  return translatorBinary;
}

function buildNative(options: Options): string | null {
  if (options.platform !== "mac") return null;
  const translatorBinary = resolveTranslatorBinary(options);
  for (const name of ADDONS) {
    if (options.skipBuild && NodeFS.existsSync(addonPath(name))) continue;
    log(`Building native/${name} (arm64)...`);
    buildAddon(name);
  }
  return translatorBinary;
}

function assertBuilt(): void {
  const requiredInputs = [
    NodePath.join(desktopDir, "dist-electron", "main.cjs"),
    NodePath.join(desktopDir, "dist-electron", "backend.cjs"),
    NodePath.join(desktopDir, "dist-electron", "preload.cjs"),
    NodePath.join(webDir, "dist", "index.html"),
  ];
  const missing = requiredInputs.filter((path) => !NodeFS.existsSync(path));
  if (missing.length > 0) {
    fail(`Missing build output (drop --skip-build?):\n  ${missing.join("\n  ")}`);
  }
}

function stageApp(translatorBinary: string | null): string {
  const stageDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "otter-mail-stage-"));
  log(`Staging in ${stageDir}`);
  const notMap = (source: string) => !source.endsWith(".map");
  copyDir(
    NodePath.join(desktopDir, "dist-electron"),
    NodePath.join(stageDir, "dist-electron"),
    notMap,
  );
  copyDir(NodePath.join(webDir, "dist"), NodePath.join(stageDir, "renderer"), notMap);
  copyDir(NodePath.join(desktopDir, "resources"), NodePath.join(stageDir, "resources"));
  for (const name of NOTICES) {
    NodeFS.copyFileSync(NodePath.join(repoRoot, name), NodePath.join(stageDir, name));
  }
  if (translatorBinary) stageNative(NodePath.join(stageDir, "bin"), translatorBinary);
  return stageDir;
}

function stageNative(binDir: string, translatorBinary: string): void {
  NodeFS.mkdirSync(binDir);
  const translator = NodePath.join(binDir, "translator");
  NodeFS.copyFileSync(translatorBinary, translator);
  NodeFS.chmodSync(translator, 0o755);
  for (const name of ADDONS) {
    NodeFS.copyFileSync(addonPath(name), NodePath.join(binDir, `${name}.node`));
  }
}

function writeEntitlements(stageDir: string, { signed }: Options) {
  const provisioningProfile = process.env.OTTER_MAC_PROVISIONING_PROFILE?.trim() || undefined;
  if (provisioningProfile && !signed) fail("A provisioning profile needs --signed.");
  if (!signed) return {};
  const entitlementsPath = NodePath.join(stageDir, "entitlements.mac.plist");
  const entitlementsInheritPath = NodePath.join(stageDir, "entitlements.inherit.mac.plist");
  const granted = provisioningProfile ? COMMUNICATION_ENTITLEMENT : "";
  NodeFS.writeFileSync(entitlementsPath, entitlements(granted));
  NodeFS.writeFileSync(entitlementsInheritPath, entitlements());
  return { entitlementsPath, entitlementsInheritPath, provisioningProfile };
}

function writeStagedPackage(stageDir: string, options: Options, versions: SourceVersions): void {
  const { platform, version, target, signed, skipNotarize } = options;
  const stagedPackageJson = {
    name: "otter-mail",
    productName: productName(platform),
    version,
    description: versions.description,
    author: AUTHOR,
    homepage: "https://otterware.app/mail/",
    ...(platform === "linux" ? { desktopName: `${LINUX_NAME}.desktop` } : {}),
    main: "dist-electron/main.cjs",
    devDependencies: { electron: versions.electron },
    build: createBuildConfig({
      platform,
      version,
      target,
      signed,
      skipNotarize,
      electronVersion: versions.electron,
      entitlementsPath: undefined,
      ...writeEntitlements(stageDir, options),
      env: process.env,
    }),
  };
  NodeFS.writeFileSync(
    NodePath.join(stageDir, "package.json"),
    `${JSON.stringify(stagedPackageJson, null, 2)}\n`,
  );
}

type SourceVersions = ReturnType<typeof readSourceVersions>;

function readSourceVersions() {
  const electron = packageInfo(
    NodePath.join(desktopDir, "node_modules", "electron", "package.json"),
  ).version;
  const { description } = packageInfo(NodePath.join(desktopDir, "package.json"));
  return { electron, description: description ?? "Your daily work, with your agents." };
}

function assertSigningEnv(env: NodeJS.ProcessEnv, { skipNotarize }: Options): void {
  const required = [
    ...(env.CSC_NAME ? [] : ["CSC_LINK", "CSC_KEY_PASSWORD"]),
    ...(skipNotarize ? [] : ["APPLE_API_KEY", "APPLE_API_KEY_ID", "APPLE_API_ISSUER"]),
  ];
  const absent = required.filter((key) => !env[key]);
  if (absent.length > 0) fail(`--signed needs ${absent.join(", ")}.`);
}

const isSigningKey = (key: string) => key.startsWith("CSC_") || key.startsWith("APPLE_");

function withoutSigning(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const unsigned = Object.entries(env).filter(([key]) => !isSigningKey(key));
  return { ...Object.fromEntries(unsigned), CSC_IDENTITY_AUTO_DISCOVERY: "false" };
}

function builderEnv(options: Options): NodeJS.ProcessEnv {
  const present: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(process.env).filter(([, value]) => value !== ""),
  );
  if (options.signed) assertSigningEnv(present, options);
  const env = options.signed ? present : withoutSigning(present);
  // The update's zip, which 7-Zip deflates at level 7 by default: level 5 takes less than half
  // the time for under 1% more to download, and is done before the DMG beside it.
  if (options.platform === "mac") env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= "5";
  if (options.verbose) {
    const scopes = [env.DEBUG, "electron-builder", "electron-osx-sign*", "electron-notarize*"];
    env.DEBUG = scopes.filter(Boolean).join(",");
  }
  return env;
}

function runElectronBuilder(stageDir: string, options: Options): void {
  const env = builderEnv(options);
  const args = [
    "--projectDir",
    stageDir,
    `--${options.platform}`,
    `--${options.arch}`,
    "--publish",
    "never",
  ];
  run(electronBuilderBin, args, { env, label: `electron-builder ${args.join(" ")}` });
}

function copyArtifacts(stageDir: string, outputDir: string): void {
  const distDir = NodePath.join(stageDir, "dist");
  const artifacts = NodeFS.readdirSync(distDir).filter(
    (name) => /\.(dmg|zip|deb|blockmap|yml)$/.test(name) && name !== "builder-debug.yml",
  );
  if (!artifacts.some((name) => /\.(dmg|zip|deb)$/.test(name))) {
    fail(`electron-builder produced no artifacts in ${distDir}.`);
  }
  NodeFS.mkdirSync(outputDir, { recursive: true });
  for (const name of artifacts) {
    NodeFS.copyFileSync(NodePath.join(distDir, name), NodePath.join(outputDir, name));
    log(`-> ${NodePath.join(outputDir, name)}`);
  }
}

async function main(): Promise<void> {
  const options = readOptions();
  if (!options) {
    console.log(HELP);
    return;
  }
  assertCanBuild(options);
  const versions = readSourceVersions();
  const updateFeed = resolvePublishConfig(options.version, process.env) ? "yes" : "none";
  log(
    `Otter ${options.version} for ${options.platform}/${options.target} (arch=${options.arch}, ` +
      `update feed=${updateFeed}, signed=${options.signed})`,
  );

  const translatorBinary = await buildAppAndTranslator(options);
  assertBuilt();
  const stageDir = stageApp(translatorBinary);
  writeStagedPackage(stageDir, options, versions);
  runElectronBuilder(stageDir, options);
  copyArtifacts(stageDir, options.outputDir);

  if (options.keepStage) log(`Kept stage at ${stageDir}`);
  else NodeFS.rmSync(stageDir, { recursive: true, force: true });
}

if (import.meta.main) await main();
