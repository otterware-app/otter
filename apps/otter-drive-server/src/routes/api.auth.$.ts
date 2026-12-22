import { D1Client } from "@effect/sql-d1/D1Client";
import { runDrive } from "../server/database";
import * as S from "effect/Schema";
import { attempt } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { authenticate } from "#/server/actor";
import { listFolders } from "#/server/folders";
import { respond } from "#/server/http";
import { createAuth } from "#/server/auth";
import { browserAuth } from "#/server/browser-auth";
import { preflight, withCors } from "#/server/cors";

const organizations = S.Struct({ data: S.Array(S.Unknown) });
const readOrganizations = S.decodeUnknownEffect(organizations);
function handler({ request }: { request: Request }) {
  return runDrive(env, answer(request).pipe(Effect.map((response) => withCors(request, response))));
}

const answer = Effect.fnUntraced(function* (request: Request) {
  const auth = createAuth(env, yield* D1Client);
  const browser = yield* browserAuth(request, env, auth);
  if (browser) return browser;
  // Older installed CLIs can still discover/select their existing drives.
  if (new URL(request.url).pathname === "/api/auth/organization/list" && request.method === "GET") {
    return yield* respond(
      Effect.gen(function* () {
        const result = yield* listFolders(yield* authenticate(request, auth));
        const { data } = yield* readOrganizations(yield* attempt(() => result.json()));
        return Response.json(data);
      }),
    );
  }
  return yield* attempt(() => auth.handler(request));
});

export const Route = createFileRoute("/api/auth/$")({
  server: {
    handlers: {
      GET: handler,
      POST: handler,
      PUT: handler,
      PATCH: handler,
      DELETE: handler,
      OPTIONS: ({ request }) => preflight(request),
    },
  },
});
