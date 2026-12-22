import { runDrive } from "../server/database";
import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { serveRawContent } from "#/server/content";
import { respond } from "#/server/http";

export const Route = createFileRoute("/raw/a/$artifactId/$versionId/$")({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        runDrive(
          env,
          respond(
            serveRawContent(request, env, params.artifactId, params.versionId, params._splat ?? ""),
          ),
        ),
    },
  },
});
