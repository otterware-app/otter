# Otter for Hermes

The `otter` platform plugin lets a Hermes gateway deliver scheduled results and messages to
Otter chats. Each message stays in a Hermes session. Otter reads the session through the
Hermes API server. The relay receives a session ID and notification metadata, including the
chat title when available. It never receives the message text.

Basic chat uses the API server directly. Adding Hermes in Otter never installs gateway code.

## Install from upstream

Run this on the Hermes machine, after reviewing the source and its dependency declaration.

```sh
hermes plugins install otterware-app/otter/extensions/hermes/gateway --enable
```

Review the dependency prompt if Hermes asks to install `aiohttp`. On hosts that support it,
`--yes-deps` grants that consent up front. Omit `--enable` to enable the platform later
with `hermes plugins enable otter`.

On hosts whose `hermes plugins install --help` lists `--ref`, append `--ref "$commit"` to
pin an exact, reviewed 40-character Git commit. To upgrade a pin, repeat the install with
`--force --ref "$next_commit"`. Keep the same source path. The companion's version lives in
`plugin.yaml` and is independent of both Hermes and Otter.

The older Hermes 0.19.0 CLI supports `--enable` and `--force`. Omit `--yes-deps` and
`--ref` on that host, ensure `aiohttp` is available in the Hermes environment and use
the verified ZIP below if you need to pin a release.

## Install a verified local release

Use the trusted `release.py` helper from a reviewed checkout on a POSIX host with Python
3.10 or later. This is a separate choice for local deployments. Start with a Hermes profile
that has no `otter` installation and an environment satisfying `plugin.yaml`.

```sh
python3 -I release.py build --output "$out"
python3 -I release.py verify "$archive" --sha256 "$pin"
python3 -I release.py install "$archive" --sha256 "$pin" --home "$HERMES_HOME"
hermes plugins enable otter
```

`$out` is a build directory. Use the resulting ZIP path for `$archive`, the trusted build's
lowercase SHA-256 for `$pin` and the existing absolute profile path for `$HERMES_HOME`.
The helper switches only the `plugins/otter` link. It leaves settings, dependencies and
sessions to Hermes. To upgrade or roll back, supply both the desired and current digests.

```sh
python3 -I release.py install "$next_archive" --sha256 "$next_pin" \
  --home "$HERMES_HOME" --replace-sha256 "$pin"
hermes plugins info otter
hermes gateway restart
```

The helper refuses to replace an upstream installation or a modified release. See the
[companion guide](https://github.com/otterware-app/otter/blob/main/docs/gateway-companions.md) for distribution and compatibility checks.

## Set up

Get a channel token from your Hermes agent's settings in Otter. Set both values in Hermes,
then restart the gateway. Keep the token private.

```sh
hermes config set OTTER_RELAY_URL https://relay.otterware.app
hermes config set OTTER_CHANNEL_TOKEN "$OTTER_CHANNEL_TOKEN"
hermes gateway restart
```

The gateway log and the API server's `/health/detailed` should report `otter` as connected.

## Choose a destination

| Target               | Destination                                                  |
| -------------------- | ------------------------------------------------------------ |
| `otter`              | The home chat from `OTTER_HOME_CHANNEL`, defaulting to `new` |
| `otter:new`          | A new chat for each delivery                                 |
| `otter:<session id>` | An existing Hermes session                                   |

Use `otter` on hosts with no support for custom platform target parsing. Set
`OTTER_HOME_CHANNEL` to an existing session ID for a fixed destination. A scheduled job
titles each new session with the job's name. Other new deliveries use the title “Hermes”.

```sh
hermes cron create "0 7 * * *" "Write my morning brief" --name "Morning brief" --deliver otter
hermes send -t otter "Your build finished."
```

## Develop

From the repository root, test the installer with the Python standard library, then run
the platform compatibility suite in the same environment as CI.

```sh
python3 -I -B extensions/hermes/gateway/tests/test_release.py
uv run --no-project --python 3.12 --with hermes-agent==0.19.0 --with aiohttp --with pytest \
  pytest -q -p no:cacheprovider --import-mode=importlib extensions/hermes/gateway/tests
```
