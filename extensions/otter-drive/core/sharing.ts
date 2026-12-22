import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import {
  peopleResponseSchema,
  type ShareRole,
  type Sharing,
  sharingResponseSchema,
} from "@otter/contracts/drive";
import type { ShareTarget } from "../shared/operations.ts";
import * as answers from "./answers.ts";
import { signedIn, API } from "./account.ts";
import { allFolders, reachable } from "./folders.ts";
import { ask } from "./transport.ts";
import { ref } from "./documents.ts";
import { documentAccess } from "./access.ts";
import { forget } from "./cache.ts";

const readPeople = S.decodeUnknownEffect(peopleResponseSchema);
const readSharing = S.decodeUnknownEffect(sharingResponseSchema);
const readChange = S.decodeUnknownEffect(S.NullishOr(sharingResponseSchema));
const sharingCall = Effect.fnUntraced(function* <A>(
  answer: (input: unknown) => Effect.Effect<A, S.SchemaError>,
  target: ShareTarget,
  rest: string,
  init?: RequestInit,
) {
  if (target.type === "folder") {
    // A shared drive's members are managed from Settings, on or off here; its
    // folders, like its documents, only when it's on.
    const auth = yield* signedIn;
    const list = yield* allFolders(auth);
    const drive = list.find((f) => f.id === target.id && f.kind === "shared" && !f.parentId);
    if (!drive) yield* reachable(target.id);
    return yield* ask(answer, `${API}/folders/${ref(target.id)}/sharing${rest}`, { init, auth });
  }
  const { auth, folder } = yield* documentAccess(target.id, target.folderId);
  return yield* ask(answer, `${API}/artifacts/${ref(target.id)}/sharing${rest}`, {
    init,
    auth,
    folder,
  });
});

export const sharing = (target: ShareTarget): Effect.Effect<Sharing, Error> =>
  Effect.map(sharingCall(readSharing, target, ""), ({ data }) => data);

export const sharePeople = Effect.fnUntraced(function* (
  target: ShareTarget,
  input: { emails: string[]; role: ShareRole; notify: boolean; message?: string },
) {
  const done = yield* sharingCall(readSharing, target, "/people", {
    method: "POST",
    body: JSON.stringify(input),
  });
  forget(target.type === "artifact" ? target.id : undefined);
  return done;
});

/** A person's access: a role, or null to remove it (yours too: leaving answers nothing). */
export const setShareRole = Effect.fnUntraced(function* (
  target: ShareTarget,
  entryId: string,
  role: ShareRole | null,
) {
  const done = yield* sharingCall(
    readChange,
    target,
    `/people/${ref(entryId)}`,
    role ? { method: "PATCH", body: JSON.stringify({ role }) } : { method: "DELETE" },
  );
  forget(target.type === "artifact" ? target.id : undefined);
  forget();
  return done ?? null;
});

/** Anyone with the link: on as a viewer's or an editor's, or off (null). */
export const setShareLink = Effect.fnUntraced(function* (
  target: ShareTarget,
  role: ShareRole | null,
) {
  const done = yield* sharingCall(
    readSharing,
    target,
    "/link",
    role ? { method: "PUT", body: JSON.stringify({ role }) } : { method: "DELETE" },
  );
  forget(target.type === "artifact" ? target.id : undefined);
  forget();
  return done;
});

export const suggestPeople = Effect.fnUntraced(function* (query: string) {
  const auth = yield* signedIn;
  const path = `${API}/people?q=${encodeURIComponent(query)}`;
  return (yield* ask(readPeople, path, { auth })).data;
});

export const me = Effect.fnUntraced(function* () {
  const auth = yield* signedIn;
  auth.cache.userId ??= (yield* ask(answers.readMe, `${API}/me`, { auth })).data.userId;
  return { userId: auth.cache.userId };
});
