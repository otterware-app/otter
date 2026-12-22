import { runDrive } from "../server/database";
import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { serveThumbnail } from "#/server/content";
import { respond } from "#/server/http";

export const Route = createFileRoute("/raw/thumbnail/$token")({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        runDrive(env, respond(serveThumbnail(request, env, params.token))),
    },
  },
});
