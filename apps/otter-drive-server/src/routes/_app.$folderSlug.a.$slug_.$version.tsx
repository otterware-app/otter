import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { createFileRoute } from "@tanstack/react-router";
import { DocumentRoute } from "#/main/drive/document-route";

export const Route = createFileRoute("/_app/$folderSlug/a/$slug_/$version")({
  validateSearch: S.decodeUnknownSync(
    S.Struct({
      sheet: S.optional(S.Trim.check(S.isBetweenLength(1, 100))).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
      ),
    }),
  ),
  component: VersionRoute,
});

function VersionRoute() {
  const { folderSlug, slug, version } = Route.useParams();
  const { sheet } = Route.useSearch();
  const number = Number(version.replace(/^v/, ""));
  return (
    <DocumentRoute
      folderSlug={folderSlug}
      slug={slug}
      sheet={sheet}
      version={Number.isInteger(number) ? number : undefined}
    />
  );
}
