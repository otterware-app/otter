# Gateway companions

Otter connects to a gateway through an app extension. A gateway administrator can separately
install a companion there for scheduled deliveries and other host features. Basic chat can work
without a companion. Adding an agent in Otter never installs or updates gateway software.

Each team owns both ends of its protocol. The gateway package lives beside the app code under
`gateway/`. The app ships its own extension through the bundled registry. Gateway code runs
under the host's plugin policy and has its own release process. The [installable extension
catalog](extension-authoring.md) accepts declarative packages for Otter and cannot install
gateway companions.

| Host     | Package and authoritative version                                                                         | Setup                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| OpenClaw | [`@otterware/openclaw-otter`](../extensions/openclaw/gateway/package.json) on npm, channel ID `otter`     | [Install, configure and upgrade](../extensions/openclaw/gateway/README.md) |
| Hermes   | [`otter` platform manifest](../extensions/hermes/gateway/plugin.yaml), Git revision or verified local ZIP | [Install, configure and upgrade](../extensions/hermes/gateway/README.md)   |

## What each side expects

- **OpenClaw** advertises its methods when Otter connects. `chat.send` handles normal chat.
  `otter.chat.send` adds owner delivery when authorized. `otter.tools.next` and
  `otter.tools.result` forward calls advertised by an active Otter device, including
  `list_connections` when both sides support it. File reads use `otter.files.get`.
  Browser control uses `otter.browser.control`, `.input`, `.events` and `.upload`.
  An older companion may support delivery and lack newer methods. Check the installed
  capabilities before enabling a feature. A failed operation with an uncertain result
  must never trigger a second send.
- **Hermes** serves chats through its API server. Otter checks `/health/detailed` for a
  connected `otter` platform before offering that delivery destination. On hosts that
  support custom target parsing, `otter:new` starts a session and `otter:<session id>`
  addresses an existing one. The base `otter` target uses the configured home chat.
- **Both** keep message text on the gateway. The companion posts routing and notification
  metadata to `/channel/v1/pointers`. That may include the agent name, chat title, time,
  session key and approval or question IDs. The app reads messages from the authenticated
  gateway. For OpenClaw deliveries to a new chat, the committed transcript identifies the
  recipient. If a relay notification fails, verify the chat is still readable after reconnect.

## Build and verify independent releases

Run the following from the root of a reviewed checkout. Use a fresh output directory and keep
the approved source commit, per-companion version and exact artifact digest together.

```sh
out=$(mktemp -d)
(cd extensions/openclaw/gateway && npm pack --offline --ignore-scripts --pack-destination "$out")
shasum -a 256 "$out"/*.tgz
python3 -I extensions/hermes/gateway/release.py build --output "$out"
```

An archive checksum authenticates the release only when the expected digest came from a
trusted channel. Compare the OpenClaw tarball with its approved SHA-256 or npm integrity.
The Hermes command prints the SHA-256 and path of its ZIP. Supply that digest separately
to `verify` and `install`. Keep setup tokens, build credentials and settings outside releases.

### OpenClaw

Set the package version in the companion's `package.json` before publishing a changed release.
Its peer range and SDK declaration describe host expectations. A checkout can include new
capabilities ahead of npm publication. Inspect the artifact actually being deployed.

For local verification, use a disposable profile with `openclaw plugins install "$archive"
--force --accept-capabilities` after reviewing the archive and permissions. Inspect `otter`
before and after replacing the tarball. A local archive can lack registry provenance.
For distribution use the [manual npm workflow](../.github/workflows/publish-openclaw-plugin.yml)
after compatibility checks. A version already on npm requires a new version for changes.

### Hermes

For a host-managed installation, use the Git source in the [setup guide](../extensions/hermes/gateway/README.md).
Otter gives users the command supported by both tested host versions.

```sh
hermes plugins install otterware-app/otter/extensions/hermes/gateway --enable
```

When supported, use `--ref` and the entire 40-character commit. Moving a pin is explicit.
The development image supports `--ref` and `--yes-deps`. The 0.19.0 CLI used for adapter
compatibility tests lacks both flags. Check `hermes plugins install --help` on the host
and ensure its Python environment satisfies the dependency in `plugin.yaml`.

For a POSIX host using local artifacts, transfer the reviewed `release.py` helper and ZIP.
The helper packages only runtime Python files, the manifest, README and license in fixed
order with fixed timestamps and modes. Building the same inputs produces the same bytes.
The helper refuses to overwrite an existing version with different bytes.

```sh
python3 -I release.py verify "$archive" --sha256 "$pin"
python3 -I release.py install "$archive" --sha256 "$pin" --home "$HERMES_HOME"
hermes plugins info otter
hermes plugins enable otter
```

The local installer requires an explicit absolute Hermes profile directory. It verifies
the entire archive and exact file set before writing anything. Each release gets a separate
directory under `$HERMES_HOME/otter-releases/<sha256>`. Hermes discovers the selected version
through `$HERMES_HOME/plugins/otter`. The helper manages only this link and its local releases.
It refuses to take over an existing directory, including a Git install.

For upgrades, use the same install command with the replacement ZIP and pin, adding
`--replace-sha256 "$current_pin"`. The helper checks the active release and swaps the link
atomically. Inspect the selected version, then restart the gateway to load it. Keep the prior
archive and pin. Roll back with the same command, selecting the prior package and naming the
current digest. Dependencies, activation and startup remain host responsibilities. An offline
host may need its own dependency cache prepared first.

## Check compatibility before release

The [release planner](../scripts/release-plan.ts) ignores `extensions/*/gateway/` when
choosing apps. CI still checks both archives, exercises OpenClaw's channel tests and runs
the Hermes Python suite for Hermes or shared protocol changes. A change to an integration's
`shared/` code can also ship the apps that bundle it.

```sh
node --test scripts/gateway-companions.test.ts
pnpm --dir extensions/openclaw test
uv run --no-project --python 3.12 --with hermes-agent==0.19.0 --with aiohttp --with pytest \
  pytest -q -p no:cacheprovider --import-mode=importlib extensions/hermes/gateway/tests
```

The package tests verify the npm tarball's files, tool declarations and integrity, along with
local Hermes installation, replacement and rollback. With the gateway images from
[the development stack](../scripts/agents-server/compose.yaml) already available, run
`OTTER_TEST_GATEWAY_IMAGES=1 node --test scripts/gateway-companions.test.ts`. This also uses
the actual host CLIs in network-isolated, disposable containers, replacing a test version
with the checkout's package. It checks the OpenClaw SDK entry, Hermes platform registration,
and two synthetic deliveries to the same Hermes session across the upgrade. The test captures
the relay metadata locally. No gateway service starts during those tests.

Finish with [real local gateway checks](development.md#agent-gateways) using the fake Otter
profile. Exercise a turn, a new-chat delivery and an existing destination, approval and
denial, offline delivery and reconnection. Check which chat received the message and inspect
the relay payload for accidental message text. Run both hosts when their shared protocol changes.
A gateway-only release does not require shipping the Otter apps.
