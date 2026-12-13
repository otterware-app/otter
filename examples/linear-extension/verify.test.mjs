import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readExtension, verifyCatalog } from "@otterware/sdk";

test("the generated catalog and standalone package carry the same release", async () => {
  const json = await readFile("dist/catalog.json", "utf8");
  const release = await readExtension(await readFile("dist/fieldwork.issues.otter.json", "utf8"));
  const catalog = await verifyCatalog(JSON.parse(json));
  assert.deepEqual(catalog.releases, [release]);
  assert.equal(release.otter.id, "fieldwork.issues");
  assert.equal(release.otter.contributes.messageActions[0].action, "create");
});

test("the private catalog offers an optional update and can withdraw it", async () => {
  const feed = async (version) =>
    verifyCatalog(JSON.parse(await readFile("private-" + version + ".json", "utf8")));
  const first = await readExtension(await readFile("reading-v1.otter.json", "utf8"));
  const second = await readExtension(await readFile("reading-v2.otter.json", "utf8"));
  assert.deepEqual((await feed("v1")).releases, [first]);
  assert.deepEqual((await feed("v2")).releases, [second, first]);
  assert.deepEqual(second.otter.permissions, [
    ...first.otter.permissions,
    "mail.readSelectedSubject",
  ]);
  const withdrawn = await feed("withdrawn");
  assert.deepEqual(withdrawn.releases, [first]);
  assert.deepEqual(withdrawn.revoked, [{ id: second.otter.id, version: second.version }]);
});
