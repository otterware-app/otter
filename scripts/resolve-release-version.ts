#!/usr/bin/env node

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { parseArgs } from "node:util";
import { isNightlyVersion } from "../packages/shared/src/release-channel.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const STABLE = /^(?:ios-(?:agents-)?)?v?(\d+)\.(\d+)\.(\d+)$/;

type Bump = "patch" | "minor" | "major";

export function nightlyReleaseMetadata(base: string, date: string, run: string, sha: string) {
  if (!/^\d{8}$/.test(date) || !/^[1-9]\d*$/.test(run) || !/^[0-9a-f]{7,40}$/i.test(sha)) {
    throw new Error("Nightlies need --date YYYYMMDD, --run-number (positive integer), and --sha.");
  }
  const version = `${bumpVersion(base, "patch")}-nightly.${date}.${run}`;
  return {
    version,
    tag: `v${version}`,
    name: `Otter Nightly ${version} (${sha.slice(0, 12)})`,
  };
}

export function bumpVersion(version: string, bump: Bump): string {
  const match = STABLE.exec(version);
  if (!match) throw new Error(`Not a stable version: ${version}`);
  const [major, minor, patch] = match.slice(1).map(Number) as [number, number, number];
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

type App = "mac" | "ios" | "agents";

function packageVersion(dir: string): string {
  const pkg: unknown = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repoRoot, dir, "package.json"), "utf8"),
  );
  if (!pkg || typeof pkg !== "object" || !("version" in pkg) || typeof pkg.version !== "string")
    throw new Error("Missing package version in " + dir);
  return pkg.version;
}

const APPS: Record<App, { prefix: string; name: string; sourceVersion: () => string }> = {
  mac: {
    prefix: "v",
    name: "Otter",
    sourceVersion: () => packageVersion("apps/otter-desktop"),
  },
  ios: {
    prefix: "ios-v",
    name: "Otter Mail for iPhone",
    sourceVersion: () => packageVersion("apps/otter-mail-mobile"),
  },
  agents: {
    prefix: "ios-agents-v",
    name: "Otter Agents for iPhone",
    sourceVersion: () => packageVersion("apps/otter-agents-mobile"),
  },
};

function stableTags(prefix: string): string[] {
  const out = NodeChildProcess.execFileSync(
    "git",
    ["tag", "--list", `${prefix}*`, "--sort=-v:refname"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  return out
    .split("\n")
    .filter((tag) => tag.startsWith(prefix) && /^\d+\.\d+\.\d+$/.test(tag.slice(prefix.length)));
}

function nightlyTags(): string[] {
  const args = ["tag", "--list", "v*-nightly.*", "--sort=-v:refname"];
  return NodeChildProcess.execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" })
    .trim()
    .split("\n");
}

function readArguments() {
  const { values } = parseArgs({
    options: {
      app: { type: "string", default: "mac" },
      channel: { type: "string", default: "stable" },
      date: { type: "string" },
      "run-number": { type: "string" },
      sha: { type: "string" },
      version: { type: "string" },
      tag: { type: "string" },
      bump: { type: "string", default: "patch" },
      "github-output": { type: "boolean", default: false },
    },
  });
  const { channel } = values;
  if (!APPS[values.app as App]) throw new Error(`Unknown app: ${values.app}`);
  if (channel !== "stable" && channel !== "nightly")
    throw new Error(`Unknown release channel: ${channel}`);
  const isDesktopWithoutVersion = values.app === "mac" && !values.version && !values.tag;
  if (channel === "nightly" && !isDesktopWithoutVersion)
    throw new Error("Nightlies build the Mac/Linux app with an automatically derived version.");
  return { ...values, app: values.app as App };
}

type Arguments = ReturnType<typeof readArguments>;

function nightlyRelease(args: Arguments, latestStable: string | undefined) {
  const base = latestStable ?? APPS[args.app].sourceVersion();
  return nightlyReleaseMetadata(base, args.date ?? "", args["run-number"] ?? "", args.sha ?? "");
}

function stableRelease(args: Arguments, latestStable: string | undefined) {
  const { prefix, name } = APPS[args.app];
  const requested = args.version?.trim() || args.tag?.trim() || "";
  const version =
    requested.replace(new RegExp(`^${prefix}`), "") || nextStableVersion(args, latestStable);
  if (!/^\d+\.\d+\.\d+$/.test(version))
    throw new Error(`Invalid stable release version: ${version}`);
  return { version, tag: `${prefix}${version}`, name: `${name} ${version}` };
}

function nextStableVersion({ app, bump }: Arguments, latestStable: string | undefined): string {
  const { sourceVersion } = APPS[app];
  if (!latestStable) return sourceVersion();
  if (!isBump(bump)) throw new Error(`Unknown bump: ${bump}`);
  const bumped = bumpVersion(latestStable, bump);
  if (app !== "agents") return bumped;
  const configured = sourceVersion();
  const isAhead = configured.localeCompare(bumped, "en", { numeric: true }) > 0;
  return isAhead ? configured : bumped;
}

const isBump = (bump: string): bump is Bump => ["patch", "minor", "major"].includes(bump);

function main(): void {
  const args = readArguments();
  const isNightly = args.channel === "nightly";
  const tags = stableTags(APPS[args.app].prefix);
  const release = isNightly ? nightlyRelease(args, tags[0]) : stableRelease(args, tags[0]);
  const { version, tag, name } = release;
  const isAlreadyPushed = Boolean(args.tag);
  if (!isAlreadyPushed && tags.includes(tag)) throw new Error(`${tag} was already released.`);

  const isStable = !isNightlyVersion(version);
  const previousNightly = isNightly
    ? nightlyTags().find((other) => other !== tag && isNightlyVersion(other.slice(1)))
    : undefined;
  const outputs = {
    version,
    tag,
    name,
    prerelease: String(!isStable),
    make_latest: String(isStable),
    previous_tag: previousNightly ?? tags.find((other) => other !== tag) ?? "",
  };
  const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`);
  if (args["github-output"] && process.env.GITHUB_OUTPUT) {
    NodeFS.appendFileSync(process.env.GITHUB_OUTPUT, lines.join("\n") + "\n");
  }
  console.log(lines.join("\n"));
}

if (import.meta.main) main();
