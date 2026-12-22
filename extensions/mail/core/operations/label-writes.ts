import { undisturbed } from "@otter/runtime/sql-client";
import { evaluate } from "@otter/runtime/effects";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";

import { landLabelChange } from "@otter/contracts";

import { serialByKeys } from "@otter/runtime/serial";
import { settleWrite } from "@otter/runtime/writes";
import { mailboxState, type MailboxSession } from "@otter/runtime/connections/session";
import { capabilitiesOf } from "../providers/index.ts";
import { applyLabelChanges, getMessageLabelIds } from "../storage/mail-store.ts";
import { trackLabelWrite } from "../storage/pending-label-writes.ts";
import { updateDockBadge } from "../sync/notifier.ts";

const afterEarlierWrites = mailboxState(() => serialByKeys<string>());
type Write = Effect.Effect<unknown, Error>;

const preview = Effect.fnUntraced(function* (
  owner: MailboxSession,
  ids: string[],
  add: string[],
  remove: string[],
  thread: boolean,
) {
  yield* evaluate(owner.assertActive);
  const { accountId } = owner;
  const landing = {
    archiveFolder: (yield* evaluate(() => capabilitiesOf(accountId)))?.archiveFolder,
    thread,
  };
  const edits = (yield* Effect.forEach(
    ids,
    Effect.fnUntraced(function* (id: string) {
      const prior = yield* getMessageLabelIds(accountId, id);
      if (!prior) return [];
      const landed = landLabelChange(prior, add, remove, landing);
      return [
        {
          next: { id, ...landed },
          undo: {
            id,
            add: landed.remove.filter((l) => prior.includes(l)),
            remove: landed.add.filter((l) => !prior.includes(l)),
          },
        },
      ];
    }),
  )).flat();
  yield* applyLabelChanges(
    accountId,
    edits.map((e) => e.next),
  );
  const pending = trackLabelWrite(accountId, ids, add, remove, landing);
  yield* updateDockBadge();
  return Effect.fnUntraced(function* (committed: boolean) {
    if (!owner.current()) return pending.dropped();
    if (committed) return pending.settled();
    pending.dropped();
    yield* applyLabelChanges(
      accountId,
      edits.map((e) => e.undo),
    );
    yield* updateDockBadge();
  }, undisturbed);
}, undisturbed);

export function settleLabelWrite(
  channel: string,
  owner: MailboxSession,
  ids: string[],
  add: string[],
  remove: string[],
  write: Write | ((id: string) => Write),
  { thread = false } = {},
) {
  // The snapshot and rollback belong inside the reservation. A second edit must
  // see the first edit's outcome even when both were made before the first reply.
  const apply = (affected: string[], operation: Write) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const finish = yield* preview(owner, affected, add, remove, thread);
        const exit = yield* Effect.exit(restore(operation));
        yield* finish(Exit.isSuccess(exit));
        return yield* exit;
      }),
    );

  const work =
    typeof write === "function"
      ? Effect.gen(function* () {
          // Provider promises may keep writing after interruption. Join every copy
          // before allowing another edit, and roll back only the copies that failed.
          const results = yield* Effect.forEach(ids, (id) => Effect.exit(apply([id], write(id))), {
            concurrency: 4,
          });
          for (const result of results) yield* result;
        })
      : apply(ids, write);

  const queued = afterEarlierWrites(owner)(ids, work);
  return settleWrite(
    channel,
    Effect.forkIn(queued, owner.scope, { startImmediately: true }).pipe(Effect.flatMap(Fiber.join)),
  );
}
