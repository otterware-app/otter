import { env } from "cloudflare:workers";
import { createFileRoute } from "@tanstack/react-router";
import { authenticate } from "#/server/actor";
import { notifying } from "#/server/changes";
import { answerApi } from "#/server/api";
import { createAuth } from "#/server/auth";
import { preflight, withCors } from "#/server/cors";
import { openLink } from "#/server/public-links";
import { errorResponse, HttpError, json } from "#/server/http";

async function handler({ request }: { request: Request }): Promise<Response> {
  // Await here: the route functions are async, and a rejected promise that is
  // merely returned would skip this catch and reach the client unformatted.
  try {
    return withCors(request, await route(request));
  } catch (error) {
    return withCors(request, errorResponse(error));
  }
}

async function route(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const segments = url.pathname
    .slice("/api/v1/".length)
    .split("/")
    .filter(Boolean)
    .map(decodeURIComponent);

  if (segments[0] === "auth-config" && request.method === "GET") {
    return json({
      data: {
        otterEnabled: true,
        googleEnabled: false,
        passwordEnabled: false,
      },
    });
  }

  if (
    !["GET", "HEAD"].includes(request.method) &&
    request.headers.has("cookie") &&
    request.headers.get("origin") !== new URL(env.APP_URL).origin
  )
    throw new HttpError(403, "invalid_origin", "Use the Drive app to make this request.");
  // Anyone with a link views what it shares, signed in or not.
  if (segments[0] === "links" && segments[1] && request.method === "GET")
    return openLink(request, env, segments[1], segments.slice(2));

  const auth = createAuth(env);
  const actor = await authenticate(request, env, auth);

  return notifying(env, auth, actor, request.method, segments, () =>
    answerApi(request, segments, actor),
  );
}

export const Route = createFileRoute("/api/v1/$")({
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
