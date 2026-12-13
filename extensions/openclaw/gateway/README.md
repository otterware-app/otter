# Otter for OpenClaw

Install this companion on the OpenClaw gateway to deliver messages and scheduled results
into Otter chats. Otter's app-side extension handles the gateway connection. Installing
one side leaves the other side alone.

## Install and configure

Review the package and its declared capabilities. Choose a published version and use
the channel token from your OpenClaw agent's settings in Otter.

```sh
openclaw plugins install "npm:@otterware/openclaw-otter@$version" --pin
openclaw plugins inspect otter
openclaw config set channels.otter '{"relayUrl":"https://relay.otterware.app","token":"<your channel token>"}'
openclaw gateway restart
```

Keep the token private. Choose `chat:new` for a new conversation or `chat:<session key>`
for an existing one. The gateway keeps the transcript and sends the relay the recipient
session key plus notification metadata. The message body stays on the gateway.

Tools run on an available Otter device under its access and approval policy. The gateway
offers them on owner turns only. Browser control and workspace file reads also require
the corresponding gateway methods. Configure owner access separately in Otter after
reviewing what it grants.

From version 0.3.3, `ext_list_tools` can discover tools granted to installed Otter
extensions. `ext_run_tool` uses the listed handle and parameters in that chat. A project
name appears only after its extension has agent access. Switching chats, revoking access,
updating or changing a connection can invalidate a handle. Ask for the list again.
Earlier companions keep their original tools and chat behavior.

## Change versions

For a pinned install, review the desired version and repeat the install with the new
`$version` and `--force --pin`. Inspect the result, then restart the gateway. Keep the
previous version and its integrity record for rollback.

For a reviewed local build, run `npm pack --offline --ignore-scripts` in this directory.
Verify the tarball against the SHA-256 from the trusted build before installing. OpenClaw
treats a local archive as an external source. Accept the capabilities only after review.

```sh
openclaw plugins install "$archive" --force --accept-capabilities
openclaw plugins inspect otter
openclaw gateway restart
```

The package's version, peer range and SDK compatibility declaration live in `package.json`.
The [companion guide](https://github.com/otterware-app/otter/blob/main/docs/gateway-companions.md) describes the release and test gates.
