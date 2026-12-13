import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { defineExtension, resolveContributions } from "@otterware/sdk";

const { otter } = JSON.parse(await readFile("package.json", "utf8"));
const manifest = defineExtension(otter);
const local = (...grants) => resolveContributions(manifest, ["storage.local", ...grants]);

test("the project is local and copying a subject requires a separate grant", () => {
  assert.equal(resolveContributions(manifest, []), null);
  assert.deepEqual(local().commands, otter.contributes.commands);
  assert.equal(local().messageActions, undefined);
  assert.deepEqual(
    local("mail.readSelectedSubject").messageActions,
    otter.contributes.messageActions,
  );
});

test("agent read and write are independent, even when both tools are installed", () => {
  assert.deepEqual(local().tools, []);
  assert.deepEqual(
    local("agent.read").tools.map((tool) => tool.id),
    ["find-issues"],
  );
  assert.deepEqual(
    local("agent.write").tools.map((tool) => tool.id),
    ["create-issue"],
  );
  assert.equal(local("agent.read", "agent.write").messageActions, undefined);
});
