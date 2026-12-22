import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as S from "effect/Schema";
import { createFileRoute } from "@tanstack/react-router";
import { DocumentRoute } from "#/main/drive/document-route";

export const Route = createFileRoute("/_app/$folderSlug/a/$slug")({
  validateSearch: S.decodeUnknownSync(
    S.Struct({
      sheet: S.optional(S.Trim.check(S.isBetweenLength(1, 100))).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
      ),
    }),
  ),
  component: ArtifactRoute,
});

function ArtifactRoute() {
  const { folderSlug, slug } = Route.useParams();
  const { sheet } = Route.useSearch();
  return <DocumentRoute folderSlug={folderSlug} slug={slug} sheet={sheet} />;
}
