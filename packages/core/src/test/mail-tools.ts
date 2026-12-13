import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { activateExtensions } from "@otter/runtime/extensions";
import { createRouter } from "@otter/runtime/ipc";
import { registerResource } from "@otter/runtime/connections/resources";
import mail from "@otter/extension-mail/core";
import { turnedOffMailboxes } from "@otter/extension-mail/core/visibility";

export async function installMailTools() {
  const scope = Scope.makeUnsafe();
  await Effect.runPromise(Scope.provide(activateExtensions(createRouter(), [mail]), scope));
  const stop = registerResource("mail", {
    available: () => true,
    enabled: (id) => !turnedOffMailboxes().has(id),
    onPush: async () => {},
    onSignIn: () => Effect.void,
    stop: () => {},
  });
  return async () => {
    stop();
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
}
