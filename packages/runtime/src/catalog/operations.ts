import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import {
  activeExtensions,
  catalogRequest,
  registrationKey,
  type CatalogOperations,
  type CatalogSnapshot,
} from "@otterware/sdk/host";
import {
  AccountChanged,
  accountDataId,
  activeAccountDataId,
  captureAccount,
} from "../account-copy.ts";
import { backendState, captureBackend } from "../scope.ts";
import { undisturbed } from "../sql-client.ts";
import { evaluate, type Operations } from "../effects.ts";
import { toolChanges } from "../observers.ts";
import { broadcast } from "../events.ts";
import { logger, UserError } from "../logger.ts";
import { invoke, search, toolsFor, type CatalogTool, type SelectedSubject } from "./actions.ts";
import { openDirectory, type CatalogOptions } from "./directory.ts";
import { changeInstall } from "./lifecycle.ts";
import {
  changed,
  commit,
  readRevision,
  readState,
  removeItems,
  type Installation,
} from "./store.ts";

export type CatalogHost = CatalogOptions & { selectedSubject?: SelectedSubject };

const current = backendState<{
  list?: Effect.Effect<CatalogSnapshot | undefined>;
  tools?: Effect.Effect<CatalogTool[]>;
  title?: (name: string) => string | undefined;
}>(() => ({}));

export const catalogTools = Effect.flatMap(current, (state) => state.tools ?? Effect.succeed([]));
export const catalogToolTitle = (name: string) => current.current().title?.(name);

export const catalogConnections = Effect.fnUntraced(function* (
  audience: "settings" | "agent" = "settings",
) {
  const snapshot = yield* (yield* current).list ?? Effect.undefined;
  if (!snapshot) return [];
  return activeExtensions(snapshot).flatMap(({ manifest, connections }) => {
    if (audience === "agent" && !manifest.contributes.tools?.length) return [];
    return connections.map(({ id, name }) => ({
      id,
      title: manifest.name,
      provider: manifest.id,
      label: name,
      signedIn: true,
      resources: [{ kind: "tasks" as const, granted: true, enabled: true, needs: [] }],
    }));
  });
});

const readList = S.decodeUnknownOption(catalogRequest.list, { onExcessProperty: "error" });
const readSearch = S.decodeUnknownOption(catalogRequest.search, { onExcessProperty: "error" });
const readInspect = S.decodeUnknownOption(catalogRequest.inspect, { onExcessProperty: "error" });
const readChange = S.decodeUnknownOption(catalogRequest.change, { onExcessProperty: "error" });
const readInvoke = S.decodeUnknownOption(catalogRequest.invoke, { onExcessProperty: "error" });
function parse<A>(result: Option.Option<A>) {
  if (Option.isNone(result)) throw new UserError("Invalid extension request.");
  return result.value;
}

export const createCatalog = Effect.fn("Catalog.start")(function* (options: CatalogHost) {
  const running = captureBackend();
  const { platform, developerMode, selectedSubject } = options;
  const loadDirectory = Effect.fnUntraced(function* (
    privateCatalog: CatalogHost["privateCatalog"],
  ) {
    if (!running()) return yield* Effect.fail(new AccountChanged());
    const owner = accountDataId();
    let installs: Installation[] = [];
    if (owner && developerMode && platform !== "ios") {
      const stored = yield* Effect.result(readState(owner));
      if (stored._tag === "Success") installs = stored.success.installs;
      else logger.failure("catalog", "Couldn't check development files", stored.failure);
    }
    return yield* openDirectory({ platform, developerMode, privateCatalog }, installs);
  });

  let directory = yield* loadDirectory(options.privateCatalog);
  if (!running()) return yield* Effect.fail(new AccountChanged());

  const catalog = yield* current;
  function notify(owner: string) {
    catalog.title = undefined;
    toolChanges.notify();
    try {
      broadcast("catalog:changed", { owner });
    } catch (error) {
      logger.failure("catalog", "Couldn't refresh extension views", error);
    }
  }

  const session = Effect.fnUntraced(function* ({
    owner,
    revision,
  }: {
    owner: string;
    revision?: number;
  }) {
    const sameAccount = captureAccount();
    const policy = directory;
    function check() {
      if (!running() || !sameAccount() || activeAccountDataId() !== owner)
        throw new AccountChanged();
      if (policy !== directory) throw changed();
    }
    yield* evaluate(check);
    const state = yield* readState(owner);
    if (revision !== undefined && state.revision !== revision) return yield* Effect.fail(changed());
    const snapshot = directory.snapshot(state);
    const save = <A>(edit: Effect.Effect<A, Error>) =>
      evaluate(check).pipe(
        Effect.andThen(commit(state, edit)),
        Effect.tap(() => Effect.sync(() => notify(owner))),
        undisturbed,
      );
    return { snapshot, save, state, check, sameAccount };
  });

  const operations: Operations<CatalogOperations> = {
    list: (input) =>
      evaluate(() => parse(readList(input))).pipe(
        Effect.flatMap(session),
        Effect.map(({ snapshot }) => structuredClone(snapshot)),
      ),
    search: (input) =>
      Effect.gen(function* () {
        const request = yield* evaluate(() => parse(readSearch(input)));
        const { snapshot } = yield* session(request);
        return yield* search(snapshot, request);
      }),
    inspect: (input) =>
      Effect.gen(function* () {
        const request = yield* evaluate(() => parse(readInspect(input)));
        const { check } = yield* session(request);
        const release = yield* directory.inspect(request.json);
        yield* evaluate(check);
        return release;
      }),
    change: (input) =>
      Effect.gen(function* () {
        const request = yield* evaluate(() => parse(readChange(input)));
        const { change } = request;
        const { state, save } = yield* session(request);
        const imported = change.op === "import" ? yield* directory.inspect(change.json) : undefined;
        yield* save(
          Effect.gen(function* () {
            const removal = yield* evaluate(() =>
              changeInstall(state, directory, change, imported),
            );
            if (removal) yield* removeItems(state.owner, removal);
          }),
        );
        return yield* evaluate(() => structuredClone(directory.snapshot(state)));
      }),
    invoke: (input) =>
      Effect.gen(function* () {
        const request = yield* evaluate(() => parse(readInvoke(input)));
        const host = yield* session(request);
        return yield* invoke(host, request.invocation, selectedSubject);
      }),
  };

  let cached:
    | {
        snapshot: CatalogSnapshot;
        sameAccount: () => boolean;
        registered: Map<string, CatalogTool[]>;
        tools: CatalogTool[];
      }
    | undefined;

  const live = Effect.gen(function* () {
    const owner = activeAccountDataId();
    if (!running() || !owner || platform === "ios") {
      cached = undefined;
      return;
    }
    return yield* Effect.gen(function* () {
      if (
        cached?.snapshot.owner === owner &&
        cached.sameAccount() &&
        cached.snapshot.revision === (yield* readRevision(owner))
      )
        return cached;
      const { snapshot, check, sameAccount } = yield* session({ owner });
      const previous = cached?.sameAccount() ? cached.registered : undefined;
      const registered = new Map<string, CatalogTool[]>();
      const resume = Effect.andThen(evaluate(check), session({ owner }));
      const tools = activeExtensions(snapshot).flatMap((extension) => {
        const key = registrationKey(owner, extension);
        const group = previous?.get(key) ?? toolsFor(extension, resume);
        registered.set(key, group);
        return group;
      });
      cached = { snapshot, sameAccount, registered, tools };
      return cached;
    }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          cached = undefined;
          logger.failure("catalog", "Couldn't load extensions", error);
          return undefined;
        }),
      ),
    );
  });

  let refresh = 0;
  const replacePrivateCatalog = Effect.fn("Catalog.replacePrivateCatalog")(function* (
    privateCatalog?: CatalogHost["privateCatalog"],
  ) {
    const generation = ++refresh;
    const next = yield* loadDirectory(privateCatalog);
    if (!running()) return yield* Effect.fail(new AccountChanged());
    if (generation !== refresh) return yield* Effect.fail(changed());
    directory = next;
    cached = undefined;
    const owner = accountDataId();
    if (!owner) return;
    yield* Effect.gen(function* () {
      const state = yield* readState(owner);
      yield* commit(
        state,
        Effect.sync(() => {
          for (const item of state.installs)
            if (next.blocked(item.release, item.source)) item.activation = crypto.randomUUID();
        }),
      );
    }).pipe(Effect.ensuring(Effect.sync(() => notify(owner))));
  });

  const tools = Effect.map(live, (found) => {
    catalog.title = (name) =>
      running() && found?.sameAccount()
        ? found.tools.find((tool) => tool.name === name)?.title
        : undefined;
    return found?.tools ?? [];
  });
  catalog.list = Effect.map(live, (found) => found?.snapshot);
  catalog.tools = tools;
  return { operations, tools, replacePrivateCatalog };
});
