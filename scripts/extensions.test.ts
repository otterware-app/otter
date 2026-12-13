import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { registries, validate } from "./extensions.ts";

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
    category: "integration" as const,
    kind: "module" as const,
    dataUse: "None",
    contributes: { workspaces: [{ id: "books", title: "Books" }] },
  },
  exports: { "./manifest": "manifest.ts", "./ui": "ui.ts" },
});

test("colliding ids and missing implementations fail at build time", () => {
  assert.throws(() => validate([item("a"), item("b")]), /Duplicate workspace/);
  assert.throws(() => validate([item("a"), item("a")]), /Duplicate extension/);
  assert.throws(
    () => validate([{ ...item("a"), exports: { "./manifest": "manifest.ts" } }]),
    /workspace UI/,
  );
  assert.throws(
    () => validate([{ ...item("a"), manifest: { ...item("a").manifest, kind: "agent" } }]),
    /agent implementation/,
  );
});
