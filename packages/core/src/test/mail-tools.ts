import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { activateExtensions } from "@otter/runtime/extensions";
import { operationRegistry } from "@otter/runtime/operations";
import { registerResource } from "@otter/runtime/connections/resources";
import mail from "@otter/extension-mail/core";
import { turnedOffMailboxes } from "@otter/extension-mail/core/visibility";

export async function installMailTools() {
  const scope = Scope.makeUnsafe();
  await Effect.runPromise(Scope.provide(activateExtensions(operationRegistry(), [mail]), scope));
  const stop = registerResource("mail", {
    available: () => true,
    enabled: (id) => !turnedOffMailboxes().has(id),
    onPush: () => Effect.void,
    onSignIn: () => Effect.void,
    stop: () => Effect.void,
  });
  return async () => {
    stop();
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };
}
