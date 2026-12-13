import { expect, it } from "vite-plus/test";
import { deliveryCommands } from "./connect.ts";

it("offers the same interactive installation on older and newer Hermes hosts", () => {
  const commands = deliveryCommands({ relayUrl: "https://relay.example.test", token: "fixture" });
  expect(commands).toEqual([
    "hermes plugins install otterware-app/otter/extensions/hermes/gateway --enable",
    "hermes config set OTTER_RELAY_URL https://relay.example.test",
    "hermes config set OTTER_CHANNEL_TOKEN fixture",
    "hermes gateway restart",
  ]);
});
