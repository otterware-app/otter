import * as Effect from "effect/Effect";
import type { DriveArtifact } from "../shared/operations.ts";
import { assertCurrent, signedIn, SHARED } from "./account.ts";
import { folders } from "./folders.ts";
import { artifacts, sharedWithMe } from "./lists.ts";

const documentIndex = Effect.gen(function* () {
  const auth = yield* signedIn;
  const key = `${auth.user}\n${auth.hidden.join(",")}`;
  const listed = (list: Effect.Effect<DriveArtifact[], Error>) =>
    assertCurrent(auth).pipe(
      Effect.andThen(list),
      Effect.catch(() => Effect.succeed<DriveArtifact[]>([])),
    );
  const list = yield* auth.cache.search.get(
    key,
    Effect.gen(function* () {
      const reach = yield* folders();
      const pages = yield* Effect.forEach(
        reach.slice(0, 60),
        (folder) => listed(artifacts(folder.id)),
        { concurrency: 6 },
      );
      const documents = pages.flat();
      if (!auth.hidden.includes(SHARED)) documents.push(...(yield* listed(sharedWithMe())));
      const seen = new Set<string>();
      return documents.filter((a) => !seen.has(a.id) && seen.add(a.id));
    }),
  );
  yield* assertCurrent(auth);
  return list;
});

export const search = Effect.fnUntraced(function* (query: string) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return (yield* documentIndex)
    .filter((a) => {
      const text = `${a.title} ${a.slug} ${a.description}`.toLowerCase();
      return !a.archived && words.every((w) => text.includes(w));
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 20);
});
