import * as Effect from "effect/Effect";
import { ACCOUNT_SERVICES, type ConnectionOperations } from "@otter/contracts";
import { attempt, evaluate, type Operations } from "../effects.ts";
import {
  AccountChanged,
  activeAccountDataId,
  captureAccount,
  accountDataId,
} from "../account-copy.ts";
import { captureBackend } from "../cache.ts";
import { catalogConnections } from "../catalog/operations.ts";
import { platform } from "../platform.ts";
import { cancelSignIn } from "./accounts.ts";
import { resourceFor } from "./resources.ts";
import { accountViews } from "./account-view.ts";
import { connectionAction, connectionProviders, registeredConnections } from "./registry.ts";

export const listConnections = Effect.fn("Connections.inventory")(function* (
  audience: "agent" | "settings" = "settings",
) {
  const rows = yield* registeredConnections();
  const installed = yield* evaluate(() =>
    catalogConnections(audience).map((row) => ({
      ...row,
      source: "catalog" as const,
      id: audience === "agent" ? row.id : row.provider + ":" + row.id,
    })),
  );
  return [...rows, ...installed];
});

export const connections: Operations<ConnectionOperations> = {
  accounts: accountViews,
  list: (p) =>
    p && p.owner !== (activeAccountDataId() ?? null)
      ? Effect.fail(new AccountChanged())
      : listConnections(),
  providers: () =>
    Effect.gen(function* () {
      const current = captureAccount();
      const live = captureBackend();
      const providers = connectionProviders();
      const outlook =
        providers.some(({ id }) => id === "microsoft") &&
        (yield* attempt(() => platform().microsoft?.available() ?? Promise.resolve(false)).pipe(
          Effect.catch(() => Effect.succeed(false)),
        ));
      if (!live() || !current()) return yield* Effect.fail(new AccountChanged());
      const active = ACCOUNT_SERVICES.filter((service) => resourceFor(service)?.available());
      return connectionProviders().map((provider) => {
        if (provider.source !== "account") return provider;
        const resources = active.filter((service) => provider.resources.includes(service));
        return {
          ...provider,
          resources,
          actions:
            resources.length && (provider.id !== "microsoft" || outlook)
              ? provider.actions
              : provider.actions.filter((action) => action === "disconnect"),
        };
      });
    }),
  cancelSignIn: (p) =>
    p?.owner === (activeAccountDataId() ?? null) && accountDataId() === activeAccountDataId()
      ? cancelSignIn()
      : Effect.fail(new AccountChanged()),
  check: (request) => connectionAction("check", request),
  connect: (request) => connectionAction("connect", request),
  reauthorize: (request) => connectionAction("reauthorize", request),
  disconnect: (request) => Effect.asVoid(connectionAction("disconnect", request)),
};
