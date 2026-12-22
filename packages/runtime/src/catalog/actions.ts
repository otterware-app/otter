import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import {
  CATALOG_LIMITS,
  activeExtensions,
  createItem,
  listItems,
  type ActiveExtension,
  type CatalogConnection,
  type CatalogInvocation,
  type CatalogResult,
  type CatalogSearch,
  type CatalogSelection,
  type CatalogSnapshot,
} from "@otterware/sdk/host";
import { UserError } from "../logger.ts";
import { changed, complete, create, list, matches, type Target } from "./store.ts";

export type Session = {
  snapshot: CatalogSnapshot;
  save<A>(edit: Effect.Effect<A, Error>): Effect.Effect<A, Error>;
};

export type SelectedSubject = (
  selection: Pick<CatalogSelection, "accountId" | "messageId">,
) => Effect.Effect<string, Error>;

function denied() {
  return new UserError(
    "This extension action is unavailable. Check your connections and permissions.",
  );
}

function add(session: Session, target: Target, connection: CatalogConnection, title: string) {
  return session.save(
    Effect.gen(function* () {
      if (connection.count >= CATALOG_LIMITS.records)
        return yield* Effect.fail(
          new UserError(`This list has reached ${CATALOG_LIMITS.records} items.`),
        );
      const record = yield* create(session.snapshot.owner, target, title);
      connection.count++;
      return [record];
    }),
  );
}

export function search(snapshot: CatalogSnapshot, request: CatalogSearch) {
  const extension = activeExtensions(snapshot).find(({ manifest }) => manifest.id === request.id);
  if (
    !extension?.manifest.contributes.commands?.some(
      (command) => command.id === request.contributionId && command.action === "list",
    )
  )
    return Effect.fail(denied());
  return matches(
    snapshot.owner,
    request.id,
    extension.connections.map(({ id }) => id),
    request.query,
    CATALOG_LIMITS.matches,
  );
}

export const invoke = Effect.fn("Catalog.invoke")(function* (
  session: Session,
  request: CatalogInvocation,
  selectedSubject?: SelectedSubject,
) {
  const { snapshot } = session;
  const extension = activeExtensions(snapshot).find(({ manifest }) => manifest.id === request.id);
  const connection = extension?.connections.find(({ id }) => id === request.connectionId);
  if (!extension || !connection) return yield* Effect.fail(denied());

  const { contributes } = extension.manifest;
  const id = request.contributionId;
  if (request.surface === "message") {
    if (!selectedSubject || !contributes.messageActions?.some((action) => action.id === id))
      return yield* Effect.fail(denied());
    const { accountId, messageId, subject } = request.selection;
    const current = yield* selectedSubject({ accountId, messageId });
    if (current !== subject)
      return yield* Effect.fail(
        new UserError("The subject changed. Review the message and try again."),
      );
    const input = readCreate({
      connectionId: request.connectionId,
      title: subject.replace(/\s+/g, " ").trim(),
    });
    if (input._tag === "Failure")
      return yield* Effect.fail(
        new UserError(`Choose a message with a subject of 1–${CATALOG_LIMITS.title} characters.`),
      );
    const records = yield* add(session, request, connection, input.success.title);
    return { records, revision: snapshot.revision + 1 };
  }

  const allowed =
    request.surface === "module"
      ? contributes.modules?.some((module) => module.id === id)
      : contributes.commands?.some(
          (action) => action.id === id && action.action === request.action,
        );
  if (!allowed) return yield* Effect.fail(denied());
  switch (request.action) {
    case "list":
      return {
        records: yield* list(snapshot.owner, request, request.query),
        revision: snapshot.revision,
      };
    case "create":
      return {
        records: yield* add(session, request, connection, request.title),
        revision: snapshot.revision + 1,
      };
    case "complete":
      return {
        records: [
          yield* session.save(
            complete(snapshot.owner, request, request.recordId, request.completed),
          ),
        ],
        revision: snapshot.revision + 1,
      };
  }
});

type ToolContext = { confirm(detail: string): Effect.Effect<void, Error> };
export type CatalogTool = {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  approval: (args: Record<string, unknown>) => string;
  input: { type: "object"; properties: Record<string, unknown>; required: string[] };
  run(args: Record<string, unknown>, ctx: ToolContext): Effect.Effect<CatalogResult, Error>;
};

export function toolsFor(
  { manifest, activation, version, connections }: ActiveExtension,
  resume: Effect.Effect<Session, Error>,
): CatalogTool[] {
  if (!connections.length) return [];
  return (manifest.contributes.tools ?? []).map(({ id, title, action }): CatalogTool => {
    const readOnly = action === "list";
    return {
      name: "ext_" + manifest.id.replace(".", "_") + "_" + id,
      title,
      description: (readOnly ? "Find items in " : "Add a local item to ") + manifest.id,
      readOnly,
      approval: ({ connectionId }) =>
        JSON.stringify([
          "extension",
          manifest.id,
          version,
          activation,
          id,
          connections.some((connection) => connection.id === connectionId) ? connectionId : null,
        ]),
      input: {
        type: "object",
        properties: {
          connectionId: {
            type: "string",
            enum: connections.map(({ id }) => id),
            description: connections.map(({ id, name }) => name + " (" + id + ")").join(", "),
          },
          ...(readOnly ? { query: { type: "string" } } : { title: { type: "string" } }),
        },
        required: readOnly ? ["connectionId"] : ["connectionId", "title"],
      },
      run: (args, ctx) =>
        Effect.gen(function* () {
          const input = (readOnly ? readList : readCreate)(args);
          if (input._tag === "Failure") return yield* Effect.fail(denied());
          const data = input.success;
          const destination = { id: manifest.id, connectionId: data.connectionId };
          if (!connections.some(({ id }) => id === data.connectionId))
            return yield* Effect.fail(denied());
          const resolve = Effect.gen(function* () {
            const session = yield* resume;
            const live = activeExtensions(session.snapshot).find(
              (item) => item.manifest.id === manifest.id,
            );
            const connection = live?.connections.find((item) => item.id === data.connectionId);
            if (!live || live.activation !== activation || live.version !== version)
              return yield* Effect.fail(changed());
            if (!connection) return yield* Effect.fail(changed());
            if (
              !live.manifest.contributes.tools?.some(
                (tool) => tool.id === id && tool.action === action,
              )
            )
              return yield* Effect.fail(denied());
            return { session, connection };
          });
          const { session, connection } = yield* resolve;
          if ("title" in data) {
            yield* ctx.confirm(
              "Add “" + data.title + "” to " + connection.name + " (" + manifest.id + ")?",
            );
            // Approval can outlive unrelated edits. Commit against the latest item count
            // only if the approval still names this activation and destination.
            const approved = yield* resolve;
            return {
              records: yield* add(approved.session, destination, approved.connection, data.title),
              revision: approved.session.snapshot.revision + 1,
            };
          }
          const { owner, revision } = session.snapshot;
          const records = yield* list(owner, destination, data.query, CATALOG_LIMITS.matches);
          return { records, revision };
        }),
    };
  });
}

const readCreate = S.decodeUnknownResult(createItem, { onExcessProperty: "error" });
const readList = S.decodeUnknownResult(listItems, { onExcessProperty: "error" });
