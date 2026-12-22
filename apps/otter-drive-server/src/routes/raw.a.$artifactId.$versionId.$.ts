import * as Effect from "effect/Effect";
import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { serveRawContent } from "#/server/content";
import { respond } from "#/server/http";

export const Route = createFileRoute("/raw/a/$artifactId/$versionId/$")({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        Effect.runPromise(
          respond(
            serveRawContent(request, env, params.artifactId, params.versionId, params._splat ?? ""),
          ),
        ),
    },
  },
});
