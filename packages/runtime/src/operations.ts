import * as Effect from "effect/Effect";
import type { DomainOperations } from "@otter/contracts/operations";
import { RequestOrigin, type Operations } from "./effects.ts";
import { ExtensionUnavailable } from "@otter/contracts/failures";

import {
  AccountChanged,
  accountDataId,
  activeAccountDataId,
  captureAccount,
} from "./account-copy.ts";

type Operation = (params: never, origin?: number) => Effect.Effect<unknown, Error>;
export type Activation = () => symbol | undefined;
export type OperationTable = Readonly<Record<string, Operation>>;

const extensionChanged = () =>
  new ExtensionUnavailable({ message: "This extension changed. Try again." });

/** Re-enabling a package cannot make a request from its previous activation current. */
function activeOperation(run: Operation, activation: Activation, keepOutcome: boolean): Operation {
  return (params, origin) =>
    Effect.gen(function* () {
      const started = activation();
      if (!started)
        return yield* Effect.fail(
          new ExtensionUnavailable({ message: "This extension is disabled." }),
        );
      // A provider can have accepted a delivery. Never turn its receipt into a retry.
      if (keepOutcome) return yield* run(params, origin);
      const result = yield* Effect.exit(run(params, origin));
      if (started !== activation()) return yield* Effect.fail(extensionChanged());
      if (result._tag === "Failure") return yield* Effect.failCause(result.cause);
      return result.value;
    });
}

// An older tab may omit the owner. Never pass local routing metadata
// through to the provider, even for an extension-defined operation.
function accountOperation(run: Operation): Operation {
  return (params: unknown, origin) => {
    if (!params || typeof params !== "object" || !("owner" in params))
      return run(params as never, origin);
    const { owner, ...payload } = params;
    const matches =
      owner === null
        ? accountDataId() === undefined
        : typeof owner === "string" && activeAccountDataId() === owner;
    if (!matches) return Effect.fail(new AccountChanged());
    const current = captureAccount();
    return run(payload as never, origin).pipe(
      Effect.flatMap((result) =>
        current() ? Effect.succeed(result) : Effect.fail(new AccountChanged()),
      ),
    );
  };
}

export function operationRegistry() {
  const handlers = new Map<string, { run: Operation; activation?: Activation }>();

  function add(
    channel: string,
    run: Operation,
    scoped = false,
    activation?: Activation,
    keepOutcome = false,
  ) {
    if (handlers.has(channel)) throw new Error(`The channel ${channel} is already taken.`);
    const handler = scoped ? accountOperation(run) : run;
    const operation = {
      run: activation ? activeOperation(handler, activation, keepOutcome) : handler,
      activation,
    };
    handlers.set(channel, operation);
    return () => {
      if (handlers.get(channel) === operation) handlers.delete(channel);
    };
  }

  function bind<D extends keyof DomainOperations>(
    domain: D,
    operations: Partial<Operations<DomainOperations[D]>>,
    access?: { current: Activation; keepOutcome?: readonly (keyof DomainOperations[D])[] },
  ) {
    for (const name in operations) {
      const run = operations[name];
      if (run)
        add(
          domain + ":" + name,
          run,
          domain === "agent",
          access?.current,
          access?.keepOutcome?.includes(name),
        );
    }
  }

  function request(channel: string, params?: unknown, origin?: number) {
    const run = handlers.get(channel)?.run;
    if (!run)
      return Effect.fail(new ExtensionUnavailable({ message: `No handler for ${channel}.` }));
    return Effect.suspend(() => run(params as never, origin)).pipe(
      Effect.provideService(RequestOrigin, origin),
      Effect.withSpan(channel),
    );
  }

  function streamGuard(channel: string) {
    const operation = handlers.get(channel);
    const started = operation?.activation?.();
    const current = captureAccount();
    return Effect.gen(function* () {
      if (!current()) return yield* new AccountChanged();
      if (operation !== handlers.get(channel) || started !== operation?.activation?.())
        return yield* extensionChanged();
    });
  }

  return { contribute: add, bind, request, streamGuard, channels: () => [...handlers.keys()] };
}

export type OperationRegistry = ReturnType<typeof operationRegistry>;
