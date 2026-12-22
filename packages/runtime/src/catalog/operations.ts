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
import { backendCache, captureBackend } from "../cache.ts";
import { evaluate, type Operations } from "../effects.ts";
import { toolChanges } from "../observers.ts";
import { broadcast } from "../events.ts";
import { logger, UserError } from "../logger.ts";
import { invoke, search, toolsFor, type CatalogTool, type SelectedSubject } from "./actions.ts";
import { openDirectory, type CatalogOptions } from "./directory.ts";
import { changeInstall } from "./lifecycle.ts";
import { changed, commit, readRevision, readState, type Installation } from "./store.ts";

export type CatalogHost = CatalogOptions & { selectedSubject?: SelectedSubject };

const current = backendCache<{
  list?: () => CatalogSnapshot | undefined;
  tools?: () => CatalogTool[];
}>(() => ({}));

export function catalogTools() {
  return current().tools?.() ?? [];
}

export function catalogConnections(audience: "settings" | "agent" = "settings") {
  const snapshot = current().list?.();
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
}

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
  function loadDirectory(privateCatalog: CatalogHost["privateCatalog"]) {
    if (!running()) return Effect.fail(new AccountChanged());
    const owner = accountDataId();
    let installs: Installation[] = [];
    if (owner && developerMode && platform !== "ios") {
      try {
        installs = readState(owner).installs;
      } catch (error) {
        logger.failure("catalog", "Couldn't check development files", error);
      }
    }
    return openDirectory({ platform, developerMode, privateCatalog }, installs);
  }

  let directory = yield* loadDirectory(options.privateCatalog);
  if (!running()) return yield* Effect.fail(new AccountChanged());

  function notify(owner: string) {
    toolChanges.notify();
    try {
      broadcast("catalog:changed", { owner });
    } catch (error) {
      logger.failure("catalog", "Couldn't refresh extension views", error);
    }
  }

  function session({ owner, revision }: { owner: string; revision?: number }) {
    const sameAccount = captureAccount();
    const policy = directory;
    function check() {
      if (!running() || !sameAccount() || activeAccountDataId() !== owner)
        throw new AccountChanged();
      if (policy !== directory) throw changed();
    }
    check();
    const state = readState(owner);
    if (revision !== undefined && state.revision !== revision) throw changed();
    const snapshot = directory.snapshot(state);
    function save<A>(edit: () => A) {
      check();
      const result = commit(state, edit);
      notify(owner);
      return result;
    }
    return { snapshot, save, state, check, sameAccount };
  }

  const operations: Operations<CatalogOperations> = {
    list: (input) => evaluate(() => structuredClone(session(parse(readList(input))).snapshot)),
    search: (input) =>
      evaluate(() => {
        const request = parse(readSearch(input));
        return search(session(request).snapshot, request);
      }),
    inspect: (input) =>
      Effect.gen(function* () {
        const request = yield* evaluate(() => parse(readInspect(input)));
        const { check } = yield* evaluate(() => session(request));
        const release = yield* directory.inspect(request.json);
        yield* evaluate(check);
        return release;
      }),
    change: (input) =>
      Effect.gen(function* () {
        const request = yield* evaluate(() => parse(readChange(input)));
        const { change } = request;
        const { state, save } = yield* evaluate(() => session(request));
        const imported = change.op === "import" ? yield* directory.inspect(change.json) : undefined;
        return yield* evaluate(() => {
          save(() => changeInstall(state, directory, change, imported));
          return structuredClone(directory.snapshot(state));
        });
      }),
    invoke: (input) =>
      Effect.gen(function* () {
        const request = yield* evaluate(() => parse(readInvoke(input)));
        const host = yield* evaluate(() => session(request));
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

  function live() {
    const owner = activeAccountDataId();
    if (!running() || !owner || platform === "ios") {
      cached = undefined;
      return;
    }
    try {
      if (
        cached?.snapshot.owner === owner &&
        cached.sameAccount() &&
        cached.snapshot.revision === readRevision(owner)
      )
        return cached;
      const { snapshot, check, sameAccount } = session({ owner });
      const previous = cached?.sameAccount() ? cached.registered : undefined;
      const registered = new Map<string, CatalogTool[]>();
      const resume = () => {
        check();
        return session({ owner });
      };
      const tools = activeExtensions(snapshot).flatMap((extension) => {
        const key = registrationKey(owner, extension);
        const group = previous?.get(key) ?? toolsFor(extension, resume);
        registered.set(key, group);
        return group;
      });
      cached = { snapshot, sameAccount, registered, tools };
      return cached;
    } catch (error) {
      cached = undefined;
      logger.failure("catalog", "Couldn't load extensions", error);
    }
  }

  let refresh = 0;
  const replacePrivateCatalog = Effect.fn("Catalog.replacePrivateCatalog")(function* (
    privateCatalog?: CatalogHost["privateCatalog"],
  ) {
    const generation = ++refresh;
    const next = yield* loadDirectory(privateCatalog);
    yield* evaluate(() => {
      if (!running()) throw new AccountChanged();
      if (generation !== refresh) throw changed();
      directory = next;
      cached = undefined;
      const owner = accountDataId();
      if (!owner) return;
      try {
        const state = readState(owner);
        commit(state, () => {
          for (const item of state.installs)
            if (next.blocked(item.release, item.source)) item.activation = crypto.randomUUID();
        });
      } finally {
        notify(owner);
      }
    });
  });

  const tools = () => live()?.tools ?? [];
  current().list = () => live()?.snapshot;
  current().tools = tools;
  return { operations, tools, replacePrivateCatalog };
});
