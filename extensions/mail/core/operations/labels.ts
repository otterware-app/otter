import { undisturbed } from "@otter/runtime/sql-client";
import { mailboxSession, type MailboxSession } from "@otter/runtime/connections/session";
import * as Effect from "effect/Effect";
import { readFor, mailActivity } from "../activity.ts";
import { evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { providerFor } from "../providers/index.ts";
import * as mailStore from "../storage/mail-store.ts";
import { commit, settleWrite } from "@otter/runtime/writes";
import * as mailSync from "../sync/mail-sync.ts";
import { aliasScope, restScope } from "../accounts/alias-mailboxes.ts";
import { asString, requiredMailbox, requiredString } from "./input.ts";

const refreshLabels = Effect.fnUntraced(function* (owner: MailboxSession) {
  const { accountId } = owner;
  yield* evaluate(owner.assertActive);
  yield* (yield* evaluate(() => providerFor(accountId)))
    .listLabels(accountId)
    .pipe(
      Effect.flatMap((labels) =>
        undisturbed(
          Effect.andThen(evaluate(owner.assertActive), mailStore.upsertLabels(accountId, labels)),
        ),
      ),
    );
});

export const labels = {
  listLabels: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailActivity(accountId);
      mailSync.syncAccount(accountId);
      const alias = asString(p?.alias);
      if (alias) {
        const scope = yield* aliasScope(accountId, alias);
        return yield* readFor(owner, mailStore.getAliasLabels(accountId, scope));
      }
      let labels = yield* readFor(owner, mailStore.getLabels(accountId));
      if (labels.length === 0) {
        labels = yield* (yield* evaluate(() => providerFor(accountId))).listLabels(accountId);
        yield* undisturbed(
          Effect.andThen(evaluate(owner.assertActive), mailStore.upsertLabels(accountId, labels)),
        );
      }
      // Outlook also marks unsent items outside its Drafts folder as drafts.
      if ((yield* readFor(owner, mailStore.getSyncState(accountId))).fullSyncDone) {
        const drafts = labels.find((label) => label.id === "DRAFT");
        if (drafts)
          Object.assign(drafts, yield* readFor(owner, mailStore.countLabel(accountId, "DRAFT")));
      }
      const rest = yield* restScope(accountId);
      yield* evaluate(owner.assertActive);
      return rest
        ? yield* readFor(owner, mailStore.withoutAliasMail(accountId, labels, rest))
        : labels;
    }),

  createLabel: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const name = yield* requiredString(p?.name, "name");
      // Gmail assigns the id, so this one waits; mirror it so the renderer's
      // refetch (served from the cache) keeps showing the new label.
      const owner = mailboxSession(accountId);
      const create = (yield* evaluate(() => providerFor(accountId))).createLabel(accountId, name);
      return yield* commit(
        Effect.tap(create, (label) =>
          undisturbed(
            Effect.andThen(evaluate(owner.assertActive), mailStore.putLabel(accountId, label)),
          ),
        ),
      );
    }),

  updateLabel: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const labelId = yield* requiredString(p?.labelId, "labelId");
      const name = asString(p?.name);
      const colorRaw = p?.color as Record<string, unknown> | undefined;
      const color = colorRaw
        ? {
            backgroundColor: yield* requiredString(
              colorRaw.backgroundColor,
              "color.backgroundColor",
            ),
            textColor: yield* requiredString(colorRaw.textColor, "color.textColor"),
          }
        : undefined;
      const provider = yield* evaluate(() => providerFor(accountId));
      const revert = yield* undisturbed(
        Effect.andThen(
          evaluate(owner.assertActive),
          mailStore.editLabelLocally(accountId, labelId, { name, color }),
        ),
      );
      return yield* settleWrite(
        "gmail:updateLabel",
        Effect.andThen(
          provider.updateLabel(accountId, { labelId, name, color }),
          refreshLabels(owner),
        ),
        undisturbed(Effect.suspend(() => (owner.current() ? revert : Effect.void))),
      );
    }),

  deleteLabel: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailboxSession(accountId);
      const labelId = yield* requiredString(p?.labelId, "labelId");
      const provider = yield* evaluate(() => providerFor(accountId));
      const revert =
        provider.capabilities.foldersAndCategories && labelId.startsWith("folder:")
          ? Effect.void
          : yield* undisturbed(
              Effect.andThen(
                evaluate(owner.assertActive),
                mailStore.removeLabelLocally(accountId, labelId),
              ),
            );
      return yield* settleWrite(
        "gmail:deleteLabel",
        Effect.andThen(provider.deleteLabel(accountId, labelId), refreshLabels(owner)),
        undisturbed(Effect.suspend(() => (owner.current() ? revert : Effect.void))),
      );
    }),
} satisfies Partial<Operations<MailOperations>>;
