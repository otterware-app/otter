import * as S from "effect/Schema";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFile,
  realpath,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  EXTENSION_PERMISSIONS,
  packExtension,
  verifyCatalog,
} from "../packages/extension-sdk/src/index.ts";
import { generateDirectory, generateGuide, includeRelease } from "./extension-catalog.ts";

const readPackage = S.decodeUnknownSync(
  S.fromJsonString(S.Struct({ dependencies: S.Record(S.String, S.String) })),
);
const path = new URL("../packages/runtime/src/catalog/directory.json", import.meta.url);

test("the curated directory includes the current standalone example and all release digests verify", async () => {
  assert.equal(await generateDirectory(), await readFile(path, "utf8"));
});

test("the author guide documents the current SDK schemas", async () => {
  const guide = new URL("../docs/extension-authoring.md", import.meta.url);
  assert.equal(await generateGuide(), await readFile(guide, "utf8"));
});

test("the packed SDK creates and checks a standalone project offline", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "otter-sdk-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const sdk = join(import.meta.dirname, "../packages/extension-sdk");
  const example = join(import.meta.dirname, "../examples/linear-extension");
  const run = (cwd: string, command: string, ...args: string[]) =>
    execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      stdio: "pipe",
      env: {
        ...process.env,
        npm_config_cache: join(out, "cache"),
        npm_config_offline: "true",
        npm_config_audit: "false",
        npm_config_fund: "false",
      },
    });

  run(sdk, "pnpm", "--config.verify-deps-before-run=false", "pack", "--pack-destination", out);
  const archive = (await readdir(out)).find((file) => file.endsWith(".tgz"));
  assert.ok(archive, "pnpm pack did not produce the SDK archive");
  const manifest = readPackage(await readFile(join(sdk, "package.json"), "utf8"));
  const dependencies = await Promise.all(
    Object.keys(manifest.dependencies).map((name) => realpath(join(sdk, "node_modules", name))),
  );
  const install = (dir: string) =>
    run(
      dir,
      "npm",
      "install",
      "--prefix",
      ".",
      "--offline",
      "--ignore-scripts",
      "--no-save",
      join(out, archive),
      ...dependencies,
    );

  await writeFile(join(out, "package.json"), JSON.stringify({ private: true }));
  const project = join(out, "new");
  await mkdir(project);
  install(project);
  const cli = (...args: string[]) => run(project, "./node_modules/.bin/otter-extension", ...args);
  for (const id of ["otter.issues", "otterware.issues"])
    assert.throws(() => cli("init", id), /publisher is reserved/);
  cli("init", "studio.issues");
  assert.throws(() => cli("init", "other.issues"), /new directory/);
  const schema = JSON.parse(cli("reference")).properties.otter;
  assert.deepEqual(schema.properties.permissions.items.enum, EXTENSION_PERMISSIONS);
  assert.equal(schema.additionalProperties, false);
  assert.match(cli("validate"), /studio\.issues@/);
  run(project, "npm", "test");
  run(project, "npm", "run", "build");
  const file = join(project, "dist/studio.issues.otter.json");
  const release = JSON.parse(await readFile(file, "utf8"));
  assert.ok(cli("validate", file).includes(release.sha256));
  const next = await verifyCatalog(JSON.parse(await generateDirectory({ add: file })));
  assert.deepEqual(
    next.releases.find((item) => item.otter.id === "studio.issues"),
    release,
  );
  await writeFile(file, JSON.stringify({ ...release, version: "9999999.0.0" }));
  assert.throws(() => cli("validate", file), /digest mismatch/);
  await assert.rejects(generateDirectory({ add: file }), /digest mismatch/);

  const reviewed = join(out, "example");
  await mkdir(reviewed);
  for (const name of [
    "package.json",
    "contract.test.mjs",
    "private-catalog.mjs",
    "verify.test.mjs",
  ])
    await copyFile(join(example, name), join(reviewed, name));
  install(reviewed);
  run(reviewed, "npm", "test");
  run(reviewed, "npm", "run", "test:catalog");
});

test("curation preserves immutable versions and can withdraw a specific version", async () => {
  const prior = await verifyCatalog(JSON.parse(await readFile(path, "utf8")));
  const base = prior.releases[0];
  const next = await packExtension({ version: "9999999.0.0", otter: base.otter });
  const updated = await includeRelease(prior, next);
  assert.equal(updated.releases.length, prior.releases.length + 1);
  assert.deepEqual(updated.releases[0], next);
  assert.deepEqual(updated.releases[1], base);
  const collision = await packExtension({
    version: base.version,
    otter: { ...base.otter, description: "An edited release." },
  });
  assert.throws(() => includeRelease(updated, collision), /Bump the package version/);
  const withdraw = next.otter.id + "@" + next.version;
  const revoked = await includeRelease(updated, next, withdraw);
  assert.deepEqual(revoked.revoked.at(-1), { id: next.otter.id, version: next.version });
  assert.deepEqual(await includeRelease(revoked, next, withdraw), revoked);
  assert.throws(() => includeRelease(updated, next, "missing.id@1.0.0"), /Unknown release/);
});
