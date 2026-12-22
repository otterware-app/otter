import { attempt, evaluate } from "../effects.ts";
import * as Effect from "effect/Effect";
import {
  EXTENSION_API_VERSION,
  compareVersions,
  readCatalog,
  readExtension,
  verifyCatalog,
  verifyRelease,
  type AppPlatform,
  type ExtensionCatalog,
  type ExtensionRelease,
} from "@otterware/sdk";
import {
  RESERVED_PUBLISHERS,
  extensionApiError,
  type CatalogEntry,
  type CatalogSource,
  type CatalogSnapshot,
} from "@otterware/sdk/host";
import { UserError } from "../logger.ts";
import type { CatalogState, Installation } from "./store.ts";
import directory from "./directory.json" with { type: "json" };

export type CatalogOptions = {
  platform: AppPlatform;
  developerMode?: boolean;
  privateCatalog?: { json: string; sha256: string } | null;
};

const releaseKey = (id: string, version: string) => id + "@" + version;
const publisher = (id: string) => id.split(".")[0];

const damagedImports = Effect.fnUntraced(function* (installs: readonly Installation[]) {
  const damaged = new Set<string>();
  const files = installs
    .filter((item) => item.source === "developer")
    .flatMap(({ release, previous }) => (previous ? [release, previous] : [release]));
  yield* Effect.forEach(
    files,
    (file) =>
      attempt(() => verifyRelease(file)).pipe(
        Effect.catch(() => Effect.sync(() => damaged.add(JSON.stringify(file)))),
      ),
    { concurrency: "unbounded", discard: true },
  );
  return damaged;
});

export const openDirectory = Effect.fnUntraced(function* (
  options: CatalogOptions,
  installs: readonly Installation[] = [],
) {
  const sources = new Map<string, CatalogSource>();
  const reserved = new Set<string>(RESERVED_PUBLISHERS);
  const approved = new Map<string, ExtensionRelease>();
  const withdrawn = new Set<string>();
  const latest = new Map<string, ExtensionRelease>();
  const host = options.platform;
  const developerMode = options.developerMode === true && host !== "ios";
  const damaged = yield* damagedImports(installs);
  let warning: string | undefined;

  function add(catalog: ExtensionCatalog, source: "directory" | "private") {
    const ids = new Set([
      ...catalog.releases.map((release) => release.otter.id),
      ...catalog.revoked.map(({ id }) => id),
    ]);
    for (const id of ids)
      if (source === "private" && reserved.has(publisher(id)))
        throw new UserError("This publisher or extension is reserved.");
    for (const id of ids) {
      sources.set(id, source);
      reserved.add(publisher(id));
    }
    for (const entry of catalog.revoked) withdrawn.add(releaseKey(entry.id, entry.version));
    for (const release of catalog.releases) {
      const { id, platforms } = release.otter;
      const key = releaseKey(id, release.version);
      if (host === "ios" || !platforms.includes(host) || withdrawn.has(key)) continue;
      approved.set(key, release);
      // Catalogs arrive in descending version order.
      if (!latest.has(id)) latest.set(id, release);
    }
  }

  if (host !== "ios") {
    add(yield* attempt(() => verifyCatalog(directory)), "directory");
    if (options.privateCatalog === null) {
      warning = "The private catalog could not be opened. Its extensions are inactive.";
    } else if (options.privateCatalog) {
      const { json, sha256 } = options.privateCatalog;
      const outcome = yield* Effect.result(
        Effect.gen(function* () {
          const catalog = yield* attempt(() => readCatalog(json, sha256));
          yield* evaluate(() => add(catalog, "private"));
        }),
      );
      if (outcome._tag === "Failure") {
        const error = outcome.failure;
        const version = extensionApiError(error);
        warning = version
          ? `The private catalog is inactive. ${version}`
          : "The private catalog could not be verified. Its extensions are inactive.";
      }
    }
  }

  function blocked(release: ExtensionRelease, source: CatalogSource) {
    const { id, platforms } = release.otter;
    if (host === "ios" || !platforms.includes(host)) return "Unavailable on this device.";
    const key = releaseKey(id, release.version);
    if (withdrawn.has(key)) return "The publisher withdrew this version.";
    if (source === "developer") {
      if (!developerMode) return "Development extensions are disabled.";
      if (reserved.has(publisher(id))) return "This publisher is reserved.";
      if (damaged.has(JSON.stringify(release)))
        return "This development file failed its digest check.";
    } else {
      const trusted = approved.get(key);
      if (
        sources.get(id) !== source ||
        !trusted ||
        trusted.sha256 !== release.sha256 ||
        JSON.stringify(trusted.otter) !== JSON.stringify(release.otter)
      )
        return "This version is no longer available from its original catalog.";
    }
  }

  const inspect = Effect.fnUntraced(function* (json: string) {
    if (!developerMode)
      return yield* Effect.fail(new UserError("Development extensions are disabled."));
    const release = yield* attempt(() => readExtension(json)).pipe(
      Effect.mapError(
        (error) =>
          new UserError(
            extensionApiError(error) ??
              `Choose a valid extension for Otter API ${EXTENSION_API_VERSION} with a matching digest.`,
          ),
      ),
    );
    const reason = blocked(release, "developer");
    if (reason) return yield* Effect.fail(new UserError(reason));
    return release;
  });

  function snapshot({ owner, revision, installs, unavailable }: CatalogState): CatalogSnapshot {
    const entries = new Map<string, CatalogEntry>();
    for (const [id, release] of latest) {
      if (unavailable.has(id)) continue;
      entries.set(id, { id, latest: release, source: sources.get(id)!, installed: null });
    }
    for (const { source, activation, ...installed } of installs) {
      const { id } = installed.release.otter;
      const reason = blocked(installed.release, source);
      const candidate = sources.get(id) === source ? latest.get(id) : undefined;
      const rewritten =
        candidate &&
        installed.previous?.version === candidate.version &&
        installed.previous.sha256 !== candidate.sha256;
      if (
        installed.previous &&
        (blocked(installed.previous, source) ||
          compareVersions(installed.previous.version, installed.release.version) >= 0)
      )
        installed.previous = null;
      entries.set(id, {
        id,
        source,
        latest: rewritten ? null : (candidate ?? null),
        installed,
        activation,
        ...(reason ? { blocked: reason } : {}),
      });
    }
    return {
      owner,
      revision,
      developerMode,
      entries: [...entries.values()],
      ...(unavailable.size
        ? { unavailable: Array.from(unavailable, ([id, { count }]) => ({ id, count })) }
        : {}),
      ...(warning ? { warning } : {}),
    };
  }

  return { snapshot, inspect, blocked };
});

export type Directory = Effect.Success<ReturnType<typeof openDirectory>>;
