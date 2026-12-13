import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";

const source = (host: string) => join(import.meta.dirname, "..", "extensions", host, "gateway");
const images = process.env.OTTER_TEST_GATEWAY_IMAGES === "1";
const previous = "0.0.1";

function scratch(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "otter-companion-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function pack(source: string, output: string) {
  mkdirSync(output);
  const stdout = execFileSync(
    "npm",
    ["pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", output],
    { cwd: source, encoding: "utf8" },
  );
  const [record] = JSON.parse(stdout);
  const tgz = join(output, record.filename);
  assert.equal(
    record.integrity,
    "sha512-" + createHash("sha512").update(readFileSync(tgz)).digest("base64"),
  );
  return tgz;
}

test("OpenClaw ships its complete SDK entry and the gateway's exact tool contract", async (t) => {
  const root = scratch(t);
  const gateway = source("openclaw");
  const files = [
    "LICENSE",
    "README.md",
    "package.json",
    "openclaw.plugin.json",
    "index.js",
    "control.js",
    "files.js",
    "tools.js",
    "otter.js",
  ];
  const archive = pack(gateway, join(root, "current"));
  assert.deepEqual(readFileSync(archive), readFileSync(pack(gateway, join(root, "repeat"))));
  const members = execFileSync("tar", ["-tf", archive], { encoding: "utf8" }).trim().split("\n");
  assert.deepEqual(members.sort(), files.map((file) => "package/" + file).sort());
  execFileSync("tar", ["-xf", archive, "-C", root]);
  const unpacked = join(root, "package");
  for (const file of files)
    assert.deepEqual(readFileSync(join(unpacked, file)), readFileSync(join(gateway, file)));
  const pkg = JSON.parse(readFileSync(join(unpacked, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(unpacked, "openclaw.plugin.json"), "utf8"));
  assert.equal(pkg.name, "@otterware/openclaw-otter");
  assert.equal(pkg.openclaw.channel.id, "otter");
  assert.equal(manifest.id, pkg.openclaw.channel.id);
  assert.deepEqual(pkg.openclaw.extensions, ["./index.js"]);
  assert.equal(pkg.openclaw.compat.pluginApi, pkg.peerDependencies.openclaw);
  const { OTTER_TOOLS } = await import(pathToFileURL(join(unpacked, "tools.js")).href);
  assert.deepEqual(OTTER_TOOLS, manifest.contracts.tools);
  assert.ok(OTTER_TOOLS.includes("list_connections"));

  if (images) {
    writeFileSync(join(unpacked, "package.json"), JSON.stringify({ ...pkg, version: previous }));
    const prior = pack(unpacked, join(root, "prior"));
    copyFileSync(prior, join(root, "first.tgz"));
    copyFileSync(archive, join(root, "next.tgz"));
    const output = hostCheck(
      root,
      "openclaw",
      `
      export OPENCLAW_NO_AUTO_UPDATE=true
      read_host() {
        # A fresh host can hold the SQLite maintenance lease briefly after installation.
        if node openclaw.mjs "$@" >/tmp/output 2>/tmp/errors; then
          cat /tmp/output
        elif grep -q 'undergoing offline maintenance' /tmp/errors; then
          node openclaw.mjs "$@"
        else
          cat /tmp/errors >&2
          return 1
        fi
      }
      for archive in /input/first.tgz /input/next.tgz; do
        node openclaw.mjs plugins install "$archive" --force --accept-capabilities --no-enable >/tmp/install
        read_host config validate --json >/tmp/check
        read_host plugins inspect otter --json >/tmp/metadata
        node --input-type=module - <<'JS'
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
const {plugin} = JSON.parse(await readFile("/tmp/metadata","utf8"));
assert.equal(plugin.id,"otter");
assert.equal(plugin.status,"loaded");
const entry = await import(pathToFileURL(plugin.source).href);
assert.equal(entry.otterChannel.id, "otter");
console.log("Loaded " + plugin.version);
JS
      done
    `,
    );
    assert.deepEqual(output.trim().split("\n"), ["Loaded " + previous, "Loaded " + pkg.version]);
  }
});

test("Hermes verifies the package and replaces only the selected companion in a disposable profile", (t) => {
  const root = scratch(t);
  const gateway = source("hermes");
  const helper = (dir: string, ...args: string[]) =>
    execFileSync("python3", ["-I", "-B", join(dir, "release.py"), ...args], { encoding: "utf8" });
  const run = (...args: string[]) => helper(gateway, ...args);
  const build = (dir: string, file: string) => {
    const result = helper(dir, "build", "--output", join(root, "out"));
    const [, sha, artifact] = result.match(/^([0-9a-f]{64})  (.+)\n$/) ?? [];
    assert.ok(sha && artifact, "expected SHA-256 and artifact path");
    assert.equal(createHash("sha256").update(readFileSync(artifact)).digest("hex"), sha);
    run("verify", artifact, "--sha256", sha);
    copyFileSync(artifact, join(root, file));
    return sha;
  };
  const sha = build(gateway, "next.zip");
  const home = join(root, "home");
  mkdirSync(home);
  run("install", join(root, "next.zip"), "--sha256", sha, "--home", home);
  const active = join(home, "plugins", "otter");
  const current = readFileSync(join(active, "plugin.yaml"), "utf8");
  const version = current.match(/^version: (\S+)$/m)?.[1];
  assert.ok(version);
  const fixture = join(root, "fixture");
  mkdirSync(fixture);
  for (const file of [
    "LICENSE",
    "README.md",
    "__init__.py",
    "_compat.py",
    "adapter.py",
    "otter_channel.py",
    "plugin.yaml",
  ]) {
    assert.deepEqual(readFileSync(join(active, file)), readFileSync(join(gateway, file)));
    copyFileSync(join(gateway, file), join(fixture, file));
  }
  copyFileSync(join(gateway, "release.py"), join(fixture, "release.py"));
  writeFileSync(
    join(fixture, "plugin.yaml"),
    current.replace(/^version: \S+$/m, "version: " + previous),
  );
  const priorSha = build(fixture, "first.zip");
  run(
    "install",
    join(root, "first.zip"),
    "--sha256",
    priorSha,
    "--home",
    home,
    "--replace-sha256",
    sha,
  );
  run(
    "install",
    join(root, "next.zip"),
    "--sha256",
    sha,
    "--home",
    home,
    "--replace-sha256",
    priorSha,
  );
  assert.equal(readFileSync(join(active, "plugin.yaml"), "utf8"), current);

  if (images) {
    const output = hostCheck(
      root,
      "hermes",
      `
      python3 -I /input/release.py install /input/first.zip --sha256 ${priorSha} --home "$HERMES_HOME"
      for step in first next; do
        if [ "$step" = next ]; then
          python3 -I /input/release.py install /input/next.zip --sha256 ${sha} --home "$HERMES_HOME" --replace-sha256 ${priorSha}
        fi
        hermes plugins info otter >/tmp/version
        grep '^otter v' /tmp/version
        python3 - <<'PY'
import asyncio, os, sys
from pathlib import Path
from gateway.platform_registry import PlatformEntry
from hermes_state import SessionDB
home = Path(os.environ["HERMES_HOME"])
sys.path.insert(0, str(home / "plugins"))
import otter
entries = []
class Context:
    def register_platform(self, **fields):
        entries.append(PlatformEntry(source="plugin", **fields))
otter.register(Context())
assert len(entries) == 1 and entries[0].name == "otter"
sent = []
async def relay(url, token, pointer):
    sent.append(pointer)
otter.adapter.post_pointer = relay
chat = home / "original-session"
target = chat.read_text() if chat.exists() else "new"
text = "Synthetic message " + target
settings = {"relay_url": "https://relay.example.test", "token": "fake"}
result = asyncio.run(otter.adapter.deliver(settings, target, text))
key = result["message_id"]
assert len(sent) == 1 and sent[0]["sessionKey"] == key and text not in str(sent)
db = SessionDB(home / "state.db")
messages = db.get_messages(key)
db.close()
assert [entry["content"] for entry in messages] == (["Synthetic message new", text] if chat.exists() else [text])
if chat.exists():
    assert key == target
else:
    chat.write_text(key)
PY
      done
    `,
    );
    assert.deepEqual(
      output
        .trim()
        .split("\n")
        .filter((line) => line.startsWith("otter v")),
      ["otter v" + previous, "otter v" + version],
    );
  }
});

function hostCheck(root: string, host: "openclaw" | "hermes", script: string) {
  const input = join(root, "input");
  mkdirSync(input);
  chmodSync(input, 0o755);
  const archives =
    host === "openclaw" ? ["first.tgz", "next.tgz"] : ["first.zip", "next.zip", "release.py"];
  for (const file of archives) {
    const target = join(input, file);
    copyFileSync(join(file === "release.py" ? source(host) : root, file), target);
    chmodSync(target, 0o444);
  }
  const compose = readFileSync(join(import.meta.dirname, "agents-server/compose.yaml"), "utf8");
  const image = compose.match(new RegExp("^  " + host + ":\\n    image: (\\S+)$", "m"))?.[1];
  assert.ok(image);
  return execFileSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--pull",
      "never",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,mode=1777",
      "-e",
      "HOME=/tmp/user",
      "-e",
      "OPENCLAW_STATE_DIR=/tmp/agent",
      "-e",
      "HERMES_HOME=/tmp/agent",
      "-e",
      "PYTHONDONTWRITEBYTECODE=1",
      "-e",
      "NPM_CONFIG_OFFLINE=true",
      ...(host === "hermes" ? ["--user", "hermes"] : []),
      "-v",
      input + ":/input:ro",
      "--entrypoint",
      "/bin/sh",
      image,
      "-ec",
      'mkdir -p "$HOME" /tmp/agent\n' + script,
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
}
