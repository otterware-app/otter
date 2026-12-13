import * as Effect from "effect/Effect";
import { attempt } from "@otter/core/extension-kit";
import type { DriveArtifact } from "../shared/operations.ts";
import { assertCurrent, signedIn, SHARED } from "./account.ts";
import { folders } from "./folders.ts";
import { artifacts, sharedWithMe } from "./lists.ts";

async function documentIndex(): Promise<DriveArtifact[]> {
  const auth = await signedIn();
  const key = `${auth.user}\n${(auth.hidden ?? []).join(",")}`;
  const found = auth.cache.search.get(
    key,
    Effect.gen(function* () {
      const reach = yield* attempt(folders);
      const pages = yield* Effect.forEach(
        reach.slice(0, 60),
        (folder) =>
          attempt(() => {
            assertCurrent(auth);
            return artifacts(folder.id);
          }).pipe(Effect.catch(() => Effect.succeed([] as DriveArtifact[]))),
        { concurrency: 6 },
      );
      const documents = pages.flat();
      if (!(auth.hidden ?? []).includes(SHARED)) {
        const shared = yield* attempt(() => {
          assertCurrent(auth);
          return sharedWithMe();
        }).pipe(Effect.catch(() => Effect.succeed([] as DriveArtifact[])));
        documents.push(...shared);
      }
      const seen = new Set<string>();
      return documents.filter((a) => !seen.has(a.id) && seen.add(a.id));
    }),
  );
  const list = await Effect.runPromise(found);
  assertCurrent(auth);
  return list;
}

export async function search(query: string): Promise<DriveArtifact[]> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return (await documentIndex())
    .filter((a) => {
      const text = `${a.title} ${a.slug} ${a.description}`.toLowerCase();
      return !a.archived && words.every((w) => text.includes(w));
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 20);
}
