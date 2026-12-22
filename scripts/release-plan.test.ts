import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import {
  ciPlan,
  plan,
  RELAY_INPUTS,
  ships,
  TAGS,
  unreleased,
  unreleasedLogArgs,
  type App,
} from "./release-plan.ts";

const everything = (apps: string, files: readonly string[] | null, channel = "nightly") =>
  plan({ channel: channel as "nightly" | "stable", apps, changed: () => files });
const release = (...args: Parameters<typeof everything>) => {
  const { servers: _, ...apps } = everything(...args);
  return apps;
};

test("the pre-install filters cover the workspace sources each app imports", () => {
  const root = path.dirname(import.meta.dirname);
  const options = {
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    resolveJsonModule: true,
  };
  const cache = ts.createModuleResolutionCache(root, (file) => file, options);
  const tests = /\.(test|spec)\.|\/(?:test|__tests__|node_modules|dist|build)\//;
  for (const manifest of fs.globSync("apps/*/package.json", { cwd: root })) {
    const dir = path.dirname(manifest);
    const { name } = JSON.parse(fs.readFileSync(path.join(root, manifest), "utf8"));
    function includes(file: string) {
      switch (name) {
        case "@otter/otter-mail-mobile":
          return ships("iphone", [file]);
        case "@otter/otter-agents-mobile":
          return ships("agents", [file]);
        case "@otter/otter-desktop":
        case "@otter/otter-web":
        case "@otter/otter-web-server":
          return ships("desktop", [file]);
        case "@otter/otter-server":
          return ciPlan([file]).relay;
        default:
          return ciPlan([file]).build_filters.split(" ").includes(name);
      }
    }
    const seen = new Set<string>();
    function visit(file: string) {
      if (seen.has(file) || tests.test(file)) return;
      seen.add(file);
      assert.ok(includes(file), name + " is missing a release or CI input for " + file);
      if (!/\.[cm]?[tj]sx?$/.test(file)) return;
      const source = path.join(root, file);
      const { importedFiles } = ts.preProcessFile(fs.readFileSync(source, "utf8"), true, true);
      for (const { fileName: id } of importedFiles) {
        if (!/^(\.|@otter(?:ware)?\/)/.test(id)) continue;
        // Shell kit aliases refer back to the app sources already included below.
        if (/^@otter\/otter-[^/]+\/extension-kit\b/.test(id)) continue;
        const found = ts.resolveModuleName(id, source, options, ts.sys, cache).resolvedModule;
        if (id.startsWith("@")) assert.ok(found, file + " imports " + id);
        if (found) visit(path.relative(root, found.resolvedFileName));
      }
    }
    for (const file of fs.globSync(
      [dir + "/index.ts", dir + "/{scripts,src}/**/*.{tsx,ts,js,cjs,mts}"],
      { cwd: root },
    ))
      visit(file);
    assert.ok(seen.size > 0, "No sources for " + name);
  }
});

test("each app ships when what it is built from changed", () => {
  assert.deepEqual(release("auto", ["apps/otter-web/src/main/app.tsx"]), {
    desktop: true,
    iphone: false,
    agents: false,
  });
  assert.deepEqual(release("auto", ["extensions/mail/mobile/home-screen.tsx"]), {
    desktop: false,
    iphone: true,
    agents: false,
  });
  assert.deepEqual(release("auto", ["extensions/agents/mobile/chats/chats-screen.tsx"]), {
    desktop: false,
    iphone: false,
    agents: true,
  });
  assert.deepEqual(
    release("auto", ["apps/otter-mail-mobile/targets/notifications/PushState.swift"]),
    {
      desktop: false,
      iphone: true,
      agents: false,
    },
  );
  assert.deepEqual(release("auto", ["packages/shared/src/theme-palettes.ts"]), {
    desktop: true,
    iphone: true,
    agents: true,
  });
  // The web app's Worker deploys with each Mac, Linux and web release.
  assert.equal(ships("desktop", ["apps/otter-web-server/src/worker.ts"]), true);
  assert.equal(ships("desktop", ["apps/otter-desktop/src/main.ts"]), true);
  assert.equal(ships("agents", ["packages/runtime/src/identity/account-sync.ts"]), true);
  assert.equal(ships("agents", ["extensions/hermes/mobile/mark.tsx"]), true);
  assert.equal(ships("agents", ["apps/otter-mail-mobile/src/settings/licenses.json"]), false);
  assert.equal(ships("agents", ["apps/otter-mail-mobile/src/settings/settings-screen.tsx"]), false);
  assert.equal(ships("iphone", ["extensions/mail/core/protocols/imap/structures.ts"]), true);
  assert.equal(ships("iphone", ["extensions/translation/core/translation.ts"]), true);
  assert.equal(ships("iphone", ["extensions/translation/ui/index.tsx"]), false);
  assert.equal(ships("iphone", ["extensions/translation/package.json"]), true);
  assert.equal(ships("iphone", ["extensions/hermes/mobile/mark.tsx"]), false);
  assert.equal(ships("iphone", ["extensions/agents/mobile/chat/new-from-mail.tsx"]), false);
  assert.equal(ships("iphone", ["patches/postal-mime@4.0.0.patch"]), true);
  for (const file of [
    "GoogleSignIn.swift",
    "AgentPicture.swift",
    "TalkAudio.swift",
    "BrowserPage.swift",
    "AgentFaces.swift",
    "AgentFaceWriter.swift",
  ]) {
    assert.deepEqual(release("auto", [`packages/mobile/ios/${file}`]), {
      desktop: false,
      iphone: true,
      agents: true,
    });
  }
});

test("phone releases follow the extension packages each phone bundles", () => {
  for (const file of [
    "extensions/otter-drive/core/upload.ts",
    "extensions/otter-drive/shared/hooks.ts",
    "extensions/otter-drive/manifest.ts",
    "extensions/otter-drive/package.json",
    "extensions/claude/manifest.ts",
    "extensions/codex/package.json",
    "extensions/openclaw/mobile/index.ts",
    "extensions/hermes/shared/api.ts",
    "extensions/varys/core/index.ts",
  ]) {
    assert.equal(ships("agents", [file]), true, file);
    assert.equal(ships("iphone", [file]), false, file);
  }
  assert.equal(ships("iphone", ["extensions/translation/shared/operations.ts"]), true);
  assert.equal(ships("agents", ["extensions/translation/core/index.ts"]), false);
  for (const file of [
    "extensions/otter-drive/ui/index.tsx",
    "extensions/claude/desktop/index.ts",
    "extensions/otter-accounting/core/index.ts",
  ]) {
    assert.equal(ships("agents", [file]), false, file);
    assert.equal(ships("desktop", [file]), true, file);
  }
});

test("the phones share backend and client surfaces but ship their own screens", () => {
  for (const file of [
    "packages/extension-sdk/src/host.ts",
    "packages/runtime/src/catalog/directory.json",
    "packages/runtime/src/identity/account-sync.ts",
    "packages/contracts/src/extensions.ts",
    "packages/core/src/fake/demo-agents.ts",
    "extensions/agents/core/start.ts",
    "extensions/calendar/core/start.ts",
    "extensions/calendar/shared/invites/operations.ts",
    "extensions/calendar/manifest.ts",
    "extensions/mail/core/start.ts",
    // The Agents phone consumes Mail's client, e.g. for file sizes and web links.
    "extensions/mail/client/format.ts",
    "extensions/mail/client/web-links.ts",
    "extensions/mail/client/use-draft-autosave.ts",
  ]) {
    assert.deepEqual(release("auto", [file]), { desktop: true, iphone: true, agents: true }, file);
    assert.ok(ciPlan([file]).mobile_licenses, file);
  }
  assert.deepEqual(release("auto", ["extensions/agents/client/chat-files.ts"]), {
    desktop: true,
    iphone: false,
    agents: true,
  });
  assert.deepEqual(release("auto", ["extensions/browser/desktop/session.ts"]), {
    desktop: true,
    iphone: false,
    agents: false,
  });
});

test("gateway packages run companion checks without scheduling app releases or builds", () => {
  for (const file of [
    "extensions/openclaw/gateway/index.js",
    "extensions/openclaw/gateway/package.json",
    "extensions/hermes/gateway/plugin.yaml",
    "extensions/hermes/gateway/tests/test_release.py",
    "scripts/gateway-companions.test.ts",
  ]) {
    assert.deepEqual(
      release("auto", [file]),
      { desktop: false, iphone: false, agents: false },
      file,
    );
    const ci = ciPlan([file]);
    assert.ok(ci.code, file);
    assert.equal(ci.hermes, !file.startsWith("extensions/openclaw/"), file);
    assert.equal(ci.build_filters, "", file);
    assert.ok(!ci.mobile_licenses && !ci.package && !ci.relay && !ci.core, file);
  }
  const both = ["extensions/hermes/gateway/plugin.yaml", "extensions/hermes/shared/operations.ts"];
  assert.deepEqual(release("auto", both), { desktop: true, iphone: false, agents: true });
  assert.ok(ciPlan(both).hermes);
  assert.match(ciPlan(both).build_filters, /--filter @otter\/otter-web/);
});

test("CI follows shared dependencies through each workspace, including the bundled CLI", () => {
  for (const file of [
    "packages/contracts/src/relay.ts",
    "packages/extension-sdk/src/index.ts",
    "packages/shared/src/bytes.ts",
  ]) {
    const ci = ciPlan([file]);
    assert.ok(ci.accounts && ci.relay && ci.core && ci.mobile_licenses, file);
    assert.match(ci.build_filters, /--filter otterdrive/);
    assert.match(ci.build_filters, /--filter @otter\/otter-drive-server/);
    assert.match(ci.build_filters, /--filter @otter\/otter-accounting-server/);
  }
  assert.ok(ciPlan(["packages/contracts/src/relay.ts"]).hermes);
  assert.ok(ciPlan(["packages/contracts/src/operations.ts"]).hermes);
  assert.ok(ciPlan(["extensions/agents/client/api.ts"]).hermes);
  assert.ok(ciPlan(["extensions/agents/core/connections.ts"]).hermes);
  assert.equal(ciPlan(["apps/otter-drive-cli/src/index.ts"]).build_filters, "--filter otterdrive");
  assert.equal(ciPlan(["docs/gateway-companions.md"]).build_filters, "");
  assert.ok(
    Object.values(ciPlan(null)).every(Boolean),
    "run all checks when paths are unavailable",
  );
});

test("CI follows every relay input, including Mail's IMAP entry point", () => {
  for (const file of [
    "extensions/mail/package.json",
    "extensions/mail/core/protocols/common.ts",
    "extensions/mail/core/protocols/imap/client.ts",
    "packages/runtime/src/pool.ts",
  ])
    assert.ok(ciPlan([file]).relay, file);
  assert.equal(ciPlan(["extensions/mail/ui/message-reader.tsx"]).relay, false);
  assert.equal(ciPlan(["packages/core/src/core.ts"]).relay, false);
});

test("the servers ship before any app that may need them, and never with stable", () => {
  for (const file of [
    ...RELAY_INPUTS.map((input) => (input.endsWith("/") ? `${input}src/a.ts` : input)),
    "apps/otter-accounts-server/migrations/0009.sql",
    "apps/otter-drive-server/src/server/http.ts",
    "apps/otter-accounting-server/wrangler.jsonc",
    "packages/ledger/src/store.ts",
    "packages/contracts/src/drive.ts",
    "packages/ui/src/components/button.tsx",
    "pnpm-lock.yaml",
  ])
    assert.equal(everything("auto", [file]).servers, true, file);
  for (const file of [
    "extensions/mail/ui/reader.tsx",
    "apps/otter-desktop/src/main.ts",
    "apps/otter-server/README.md",
    "docs/runbook.md",
  ])
    assert.equal(everything("auto", [file]).servers, false, file);
  const drive = ["apps/otter-drive-server/src/server/http.ts"];
  for (const apps of ["desktop", "iphone", "agents"])
    assert.equal(everything(apps, drive).servers, true, apps);
  assert.equal(everything("desktop", []).servers, false);
  assert.deepEqual(everything("servers", []), {
    desktop: false,
    iphone: false,
    agents: false,
    servers: true,
  });
  assert.equal(everything("auto", null, "stable").servers, false);
});

test("servers are compared with what they all run", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "otter-servers-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: tmp, encoding: "utf8", stdio: "pipe" }).trim();
  const commit = (file: string) => {
    fs.mkdirSync(path.join(tmp, path.dirname(file)), { recursive: true });
    fs.appendFileSync(path.join(tmp, file), "x");
    git("add", ".");
    git("-c", "user.name=T", "-c", "user.email=t@example.com", "commit", "-m", file);
  };
  try {
    git("init", "-b", "main");
    commit("apps/otter-server/src/a.ts");
    assert.equal(unreleased("servers", tmp), null);
    git("tag", "servers-live");
    assert.deepEqual(unreleased("servers", tmp), []);
    commit("packages/ledger/src/b.ts");
    assert.deepEqual(unreleased("servers", tmp), ["packages/ledger/src/b.ts"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("jobs that ship to people wait for the servers", () => {
  const workflow = fs.readFileSync(
    path.join(import.meta.dirname, "../.github/workflows/release.yml"),
    "utf8",
  );
  const jobs = new Map(
    [...workflow.matchAll(/^ {2}([\w-]+):\n((?: {4}.*\n|\n)+)/gm)].map(([, name, body]) => [
      name,
      body,
    ]),
  );
  const waits = (name: string): boolean => {
    const body = jobs.get(name)!;
    const needs = /^ {4}needs: \[(.+)\]$/m.exec(body)?.[1].split(", ") ?? [];
    assert.match(body, /!cancelled\(\)/, `${name} is skipped when the servers are`);
    if (needs.includes("servers"))
      return body.includes("outputs.servers != 'true' || needs.servers.result == 'success'");
    return needs.some((need) => need !== "plan" && waits(need));
  };
  for (const name of [
    "release",
    "deploy_web_nightly",
    "deploy_web",
    "iphone",
    "iphone-update",
    "agents",
    "agents-update",
  ])
    assert.ok(jobs.has(name) && waits(name), name);
});

test("what no app is built from ships nothing", () => {
  for (const file of [
    "README.md",
    "apps/otter-mail-mobile/README.md",
    "apps/otter-agents-mobile/README.md",
    "apps/otter-drive-server/src/server.ts",
    "apps/otter-drive-cli/src/index.ts",
    "apps/website/public/index.html",
    "docs/runbook.md",
    "changelog/0.13.51.md",
    "apps/otter-server/src/worker.ts",
    "apps/otter-accounts-server/src/worker.ts",
    "apps/otter-accounting-server/src/worker.ts",
    "skills/otterdrive/SKILL.md",
    ".github/workflows/ci.yml",
    ".agents/skills/pr/SKILL.md",
  ]) {
    assert.deepEqual(release("auto", [file]), { desktop: false, iphone: false, agents: false });
  }
  assert.deepEqual(release("auto", []), { desktop: false, iphone: false, agents: false });
  // The notices are in the app; a script may be what packages it.
  assert.equal(ships("desktop", ["THIRD_PARTY_NOTICES.md"]), true);
  assert.equal(ships("desktop", ["scripts/build-desktop-artifact.ts"]), true);
});

test("with nothing to compare with, an app ships", () => {
  assert.deepEqual(release("auto", null), {
    desktop: true,
    iphone: true,
    agents: true,
  });
  const neverReleased = (app: App) => (app === "agents" ? null : []);
  assert.deepEqual(plan({ channel: "nightly", apps: "auto", changed: neverReleased }), {
    desktop: false,
    iphone: false,
    agents: true,
    servers: false,
  });
});

test("naming apps ships them whatever changed", () => {
  assert.deepEqual(release("iphone", []), { desktop: false, iphone: true, agents: false });
  assert.deepEqual(release("desktop", ["docs/runbook.md"]), {
    desktop: true,
    iphone: false,
    agents: false,
  });
  assert.deepEqual(release("all", []), { desktop: true, iphone: true, agents: true });
  assert.throws(() => release("android", []), /Unknown apps/);
});

test("an exact version is one release's", () => {
  const versioned = (apps: string, channel: "nightly" | "stable") =>
    plan({ channel, apps, version: "1.0.0", changed: () => ["apps/otter-mail-mobile/index.ts"] });
  assert.equal(versioned("iphone", "nightly").iphone, true);
  assert.equal(versioned("agents", "nightly").agents, true);
  assert.equal(versioned("auto", "stable").desktop, true);
  for (const apps of ["auto", "all", "desktop"]) {
    assert.throws(() => versioned(apps, "nightly"), /names one release/);
  }
});

test("a stable release is the desktop app's alone", () => {
  const stable = { desktop: true, iphone: false, agents: false };
  assert.deepEqual(release("auto", ["apps/otter-mail-mobile/index.ts"], "stable"), stable);
  assert.deepEqual(release("desktop", [], "stable"), stable);
  assert.throws(() => release("iphone", [], "stable"), /stable release/);
  assert.throws(() => release("all", [], "stable"), /stable release/);
});

test("unreleased checks stop at both native build tags and OTA update tags", () => {
  assert.ok(TAGS.iphone.includes("ios-v*"));
  assert.ok(TAGS.iphone.includes("ios-update-*"));
  assert.ok(TAGS.agents.includes("ios-agents-v*"));
  assert.ok(TAGS.agents.includes("ios-agents-update-*"));
  const args = unreleasedLogArgs(TAGS.iphone);
  assert.deepEqual(args.slice(-4), ["HEAD", "--not", "--tags=ios-v*", "--tags=ios-update-*"]);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "otter-release-plan-test-"));
  const git = (gitArgs: readonly string[]) =>
    execFileSync("git", gitArgs, { cwd: tmp, encoding: "utf8" }).trim();
  const commitFile = (rel: string, content: string, msg: string) => {
    const full = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    git(["add", rel]);
    git(["commit", "-m", msg]);
  };
  const runPlan = () => {
    const { servers: _, ...apps } = plan({
      channel: "nightly",
      apps: "auto",
      changed: (app) => unreleased(app, tmp),
    });
    return apps;
  };

  try {
    git(["init", "-b", "main"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);

    commitFile("apps/otter-web/src/a.ts", "1", "init");
    assert.deepEqual(runPlan(), { desktop: true, iphone: true, agents: true });

    git(["tag", "-a", "v0.1.0-nightly.20261204.1", "-m", "nightly"]);
    git(["tag", "-a", "ios-v0.1.0", "-m", "Otter Mail runtime: aaaa"]);
    git(["tag", "-a", "ios-agents-v0.1.0", "-m", "Otter Agents runtime: bbbb"]);
    assert.deepEqual(runPlan(), { desktop: false, iphone: false, agents: false });

    commitFile("docs/note.md", "hi", "docs");
    assert.deepEqual(runPlan(), { desktop: false, iphone: false, agents: false });

    commitFile("apps/otter-mail-mobile/src/x.tsx", "x", "mail js change");
    assert.deepEqual(runPlan(), { desktop: false, iphone: true, agents: false });

    git(["tag", "-af", "ios-update-aaaa", "-m", "ios-update-aaaa"]);
    assert.deepEqual(runPlan(), { desktop: false, iphone: false, agents: false });

    commitFile("apps/otter-web/src/b.ts", "2", "web change");
    assert.deepEqual(runPlan(), { desktop: true, iphone: false, agents: false });
    git(["tag", "-a", "v0.1.1", "-m", "unreleased stable tag"]);
    assert.deepEqual(runPlan(), { desktop: true, iphone: false, agents: false });
    git(["tag", "-a", "v0.1.1-nightly.20261204.2", "-m", "nightly"]);
    commitFile("apps/otter-web/package.json", '{"version":"0.1.1"}', "chore(release): v0.1.1");
    assert.deepEqual(runPlan(), { desktop: false, iphone: false, agents: false });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("every check runs when GitHub's list of changed files is incomplete", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "otter-ci-files-"));
  const file = path.join(tmp, "files.json");
  const run = (content: string) => {
    fs.writeFileSync(file, content);
    const script = path.join(import.meta.dirname, "release-plan.ts");
    return execFileSync(process.execPath, [script, "--ci-files", file], {
      encoding: "utf8",
      stdio: "pipe",
    });
  };
  try {
    const all = run("null");
    for (const check of ["code", "core", "relay", "accounts", "mobile_licenses", "package"])
      assert.match(all, new RegExp(`^${check}=true$`, "m"));
    assert.throws(() => run('{"files":[]}'), /Invalid CI file list/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
