import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { entry, registries, validate, validateExports } from "./extensions.ts";

test("the apps ship exactly their declared contributions", async () => {
  const sources = await registries();
  for (const [file, source] of sources)
    assert.equal(
      readFileSync(file, "utf8"),
      source,
      "Regenerate " + file + " with pnpm extensions:sync",
    );
  const registry = (suffix: string) => [...sources].find(([file]) => file.endsWith(suffix))![1];
  assert.match(registry("otter-desktop/src/extensions.ts"), /extension-claude\/desktop/);
  assert.doesNotMatch(
    registry("otter-web/src/web/extensions.ts"),
    /extension-(?:claude|codex)|\/desktop/,
  );
  assert.match(registry("otter-agents-mobile/src/agents/builtins.ts"), /extension-claude\/mobile/);
  assert.doesNotMatch(
    registry("otter-agents-mobile/src/extensions.ts"),
    /extension-(?:translation|claude|codex)/,
  );
  assert.match(registry("otter-mail-mobile/src/extensions.ts"), /extension-translation\/core/);
});

const item = (id: string) => ({
  name: "@otter/extension-" + id,
  manifest: {
    id,
    description: id,
    name: id,
    apiVersion: 1 as const,
    dataUse: "None",
    contributes: { modules: [{ id: "books", title: "Books", home: "home" }] },
  },
  exports: { "./manifest": "./manifest.ts", "./ui": "./ui.ts" },
});

test("colliding ids and missing implementations fail at build time", () => {
  assert.throws(() => validate([item("a"), item("b")]), /Duplicate module/);
  assert.throws(() => validate([item("a"), item("a")]), /Duplicate extension/);
  assert.throws(
    () => validate([{ ...item("a"), exports: { "./manifest": "./manifest.ts" } }]),
    /module UI/,
  );
  assert.throws(
    () =>
      validate([
        {
          ...item("a"),
          manifest: {
            ...item("a").manifest,
            contributes: { agentTypes: [{ id: "a", title: "A" }] },
          },
        },
      ]),
    /agent implementation/,
  );
});

test("valid ids always have distinct bindings, including keywords and registry imports", () => {
  const bindings = new Set(["default", "class", "runsOn", "backendOS"]);
  for (const id of ["x1", "x-1", "default", "class", "runs-on", "backend-o-s"]) {
    const pkg = item(id);
    const projected = entry(pkg, "otter-web", "ui", new Set([pkg.name]));
    assert.ok(projected);
    assert.match(projected.identifier, /^[A-Za-z_][A-Za-z0-9_]*$/);
    assert.ok(!bindings.has(projected.identifier), "Colliding binding for " + id);
    bindings.add(projected.identifier);
  }
});

test("an agent needs a portable implementation on the web and iOS", () => {
  const pkg = item("assistant");
  const manifest = {
    ...pkg.manifest,
    contributes: { agentTypes: [{ id: "assistant", title: "Assistant" }] },
  };
  const exports = { ...pkg.exports, "./desktop": "./desktop.ts" };
  for (const platforms of [undefined, ["web"], ["linux", "ios"]] as const) {
    assert.throws(
      () => validate([{ ...pkg, manifest: { ...manifest, platforms }, exports }]),
      /\.\/core/,
    );
  }
  validate([{ ...pkg, manifest: { ...manifest, platforms: ["mac", "linux"] }, exports }]);
  validate([{ ...pkg, manifest, exports: { ...exports, "./core": "./core.ts" } }]);
});

test("export targets stay inside the extension and must be files", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "otter-exports-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "core.ts"), "export default {}");
  symlinkSync(import.meta.filename, join(directory, "outside.ts"));
  validateExports(directory, { "./core": "./core.ts" });
  for (const file of ["./", "./missing.ts", "core.ts", "../", "./outside.ts", "./../file.ts"]) {
    assert.throws(() => validateExports(directory, { "./core": file }), /\.\/core/);
  }
});

test("every surface needs an implementation on the correct host", () => {
  const pkg = item("addition");
  const declaration = [{ id: "example", title: "Example" }];
  for (const contributions of [
    { tools: declaration },
    { connectionProviders: declaration },
    { agentTypes: [], tools: declaration },
  ]) {
    const manifest = { ...pkg.manifest, contributes: contributions };
    assert.throws(() => validate([{ ...pkg, manifest }]), /backend implementation/);
    const desktop = { ...pkg.exports, "./desktop": "./desktop.ts" };
    assert.throws(() => validate([{ ...pkg, manifest, exports: desktop }]), /\.\/core/);
    validate([
      { ...pkg, manifest: { ...manifest, platforms: ["linux", "mac"] }, exports: desktop },
    ]);
  }
  for (const contributes of [
    { search: declaration },
    { messageCards: declaration },
    { commands: declaration },
    { settings: declaration },
  ]) {
    const manifest = { ...pkg.manifest, contributes };
    const exports = { "./manifest": "./manifest.ts", "./core": "./core.ts" };
    assert.throws(() => validate([{ ...pkg, manifest, exports }]), /\.\/ui/);
  }
});

test("app providers and the installed-tool namespace cannot be claimed by a bundle", () => {
  const pkg = item("addition");
  for (const contributes of [
    { connectionProviders: [{ id: "google", title: "This is another service" }] },
    { tools: [{ id: "ext_reserved", title: "Reserved" }] },
  ]) {
    assert.throws(
      () =>
        validate([
          {
            ...pkg,
            manifest: { ...pkg.manifest, contributes },
            exports: { ...pkg.exports, "./core": "./core.ts" },
          },
        ]),
      /Reserved/,
    );
  }
});
