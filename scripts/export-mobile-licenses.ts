import * as S from "effect/Schema";
// Writes an Expo app's list of licenses, `apps/<app>/src/settings/licenses.json`: the packages
// whose JavaScript is in its native and DOM bundles (an `expo export`'s source maps), the packages autolinked
// into its Release build for their native code, and the notices third-party-licenses.config.json
// gives its bundle (named for the app). `node scripts/export-mobile-licenses.ts otter-agents-mobile
// [--check]`; `--check` fails when the committed list is stale.
import { spawnSync } from "node:child_process";
import { globSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { generateThirdPartyLicenseManifest } from "./lib/third-party-licenses.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const app = process.argv[2];
if (!app || app.startsWith("-")) {
  console.error("Usage: node scripts/export-mobile-licenses.ts <app> [--check]");
  process.exit(1);
}
const appDir = join(root, "apps", app);
const path = `apps/${app}/src/settings/licenses.json`;

// Its own Metro cache, so a dev server's is never touched, and the production shape: no fake data.
const work = mkdtempSync(join(tmpdir(), "otter-licenses-"));
const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: work };
delete env.EXPO_PUBLIC_OTTER_DATA;

function run(args: string[]): string {
  const result = spawnSync("npx", args, { cwd: appDir, env, encoding: "utf8", maxBuffer: 1 << 28 });
  if (result.status !== 0) {
    console.error(result.stdout, result.stderr);
    throw new Error(`npx ${args.join(" ")} failed.`);
  }
  return result.stdout;
}

const readMap = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      sources: S.optional(S.Array(S.String)),
      sections: S.optional(S.Array(S.Struct({ map: S.Struct({ sources: S.Array(S.String) }) }))),
    }),
  ),
);
const readAssets = S.decodeUnknownSync(
  S.fromJsonString(S.Record(S.String, S.Struct({ files: S.Array(S.String) }))),
);
function bundledSources(): string[] {
  const out = join(work, "export");
  run([
    "expo",
    "export",
    "--platform",
    "ios",
    "--source-maps",
    "external",
    "--no-bytecode",
    "--no-minify",
    "--dump-assetmap",
    "--output-dir",
    out,
  ]);
  const native = globSync("_expo/static/js/ios/**/*.js.map", { cwd: out });
  if (!native.length) throw new Error("expo export wrote no iOS source map.");
  // Expo embeds DOM components as a separate web bundle alongside the native app.
  const dom = globSync("www.bundle/**/*.map", { cwd: out });
  const sources = [...native, ...dom].flatMap((file) => {
    const map = readMap(readFileSync(join(out, file), "utf8"));
    return map.sections?.flatMap((section) => section.map.sources) ?? map.sources ?? [];
  });
  const assets = readAssets(readFileSync(join(out, "assetmap.json"), "utf8"));
  return [
    // Metro names a module by its path from the workspace root.
    ...sources.filter((source) => source.startsWith("/")).map((source) => join(root, source)),
    ...Object.values(assets).flatMap((asset) => asset.files),
  ];
}

const readExpo = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      modules: S.Array(
        S.Struct({
          debugOnly: S.optional(S.Boolean),
          pods: S.Array(S.Struct({ podspecDir: S.String })),
        }),
      ),
    }),
  ),
);
const readCommunity = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      reactNativePath: S.String,
      dependencies: S.Record(S.String, S.Struct({ root: S.String })),
    }),
  ),
);
function autolinkedPackages(): string[] {
  const expo = readExpo(
    run(["expo-modules-autolinking", "resolve", "--platform", "apple", "--json"]),
  );
  const community = readCommunity(
    run(["expo-modules-autolinking", "react-native-config", "--platform", "ios", "--json"]),
  );
  return [
    ...expo.modules
      .filter((module) => !module.debugOnly)
      .flatMap((module) =>
        module.pods.map((pod) =>
          join(
            pod.podspecDir,
            readdirSync(pod.podspecDir).find((file) => file.endsWith(".podspec"))!,
          ),
        ),
      ),
    ...Object.values(community.dependencies).map((dependency) =>
      join(dependency.root, "package.json"),
    ),
    join(community.reactNativePath, "package.json"),
  ];
}

let next: string;
try {
  const { entries } = await generateThirdPartyLicenseManifest({
    bundleName: app,
    configFile: join(root, "third-party-licenses.config.json"),
    packageManifests: [],
    bundledModuleIds: [...bundledSources(), ...autolinkedPackages()],
  });
  const list = entries.map(({ name, version, license, noticeText, sourceUrl }) => ({
    name,
    version,
    license,
    noticeText,
    sourceUrl,
  }));
  next = `${JSON.stringify(list, null, 2)}\n`;
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(join(root, path), "utf8");
  } catch {}
  if (current !== next) {
    console.error(`${path} is stale: run \`node scripts/export-mobile-licenses.ts ${app}\`.`);
    process.exitCode = 1;
  }
} else {
  writeFileSync(join(root, path), next);
  console.log(`Wrote ${path}`);
}
