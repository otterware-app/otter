import { runDrive } from "../server/database";
import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { startContentSession } from "#/server/content";
import { respond } from "#/server/http";

export const Route = createFileRoute("/raw/session/$token")({
  server: {
    handlers: {
      GET: ({ request, params }) =>
        runDrive(env, respond(startContentSession(request, env, params.token))),
    },
  },
});
