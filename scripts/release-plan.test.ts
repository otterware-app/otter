import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { plan, ships, TAGS, unreleased, unreleasedLogArgs, type App } from "./release-plan.ts";

const release = (apps: string, files: readonly string[] | null, channel = "nightly") =>
  plan({ channel: channel as "nightly" | "stable", apps, changed: () => files });

test("each app ships when what it is built from changed", () => {
  assert.deepEqual(release("auto", ["apps/otter-web/src/main/app.tsx"]), {
    desktop: true,
    iphone: false,
    agents: false,
  });
  assert.deepEqual(release("auto", ["apps/otter-mail-mobile/src/mail/mailbox-screen.tsx"]), {
    desktop: false,
    iphone: true,
    agents: false,
  });
  assert.deepEqual(release("auto", ["apps/otter-agents-mobile/src/chats/chats-screen.tsx"]), {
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
  assert.deepEqual(release("auto", ["packages/shared/src/themes.ts"]), {
    desktop: true,
    iphone: true,
    agents: true,
  });
  // The web app's Worker deploys with each Mac, Linux and web release.
  assert.equal(ships("desktop", ["apps/otter-web-server/src/worker.ts"]), true);
  assert.equal(ships("desktop", ["apps/otter-desktop/src/main.ts"]), true);
  assert.equal(ships("agents", ["packages/core/src/identity/account-sync.ts"]), true);
  assert.equal(ships("agents", ["extensions/hermes/mobile/mark.tsx"]), true);
  assert.equal(ships("agents", ["apps/otter-mail-mobile/src/settings/licenses-screen.tsx"]), false);
  assert.equal(ships("agents", ["apps/otter-mail-mobile/src/settings/settings-screen.tsx"]), false);
  assert.equal(ships("iphone", ["packages/core/src/mail/providers/imap/structures.ts"]), true);
  assert.equal(ships("iphone", ["extensions/translation/core/translation.ts"]), true);
  assert.equal(ships("iphone", ["extensions/translation/ui/index.tsx"]), false);
  assert.equal(ships("iphone", ["extensions/translation/package.json"]), true);
  assert.equal(ships("iphone", ["extensions/hermes/mobile/mark.tsx"]), false);
  assert.equal(ships("iphone", ["apps/otter-agents-mobile/src/chat/new-from-mail.tsx"]), false);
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
    "extensions/openclaw/gateway/index.js",
    "extensions/otter-accounting/core/index.ts",
  ]) {
    assert.equal(ships("agents", [file]), false, file);
    assert.equal(ships("desktop", [file]), true, file);
  }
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
  assert.deepEqual(release("auto", null), { desktop: true, iphone: true, agents: true });
  const neverReleased = (app: App) => (app === "agents" ? null : []);
  assert.deepEqual(plan({ channel: "nightly", apps: "auto", changed: neverReleased }), {
    desktop: false,
    iphone: false,
    agents: true,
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
  const runPlan = () =>
    plan({ channel: "nightly", apps: "auto", changed: (app) => unreleased(app, tmp) });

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
