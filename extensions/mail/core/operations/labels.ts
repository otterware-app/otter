import * as Effect from "effect/Effect";
import { mailActivity } from "../activity.ts";
import { attempt, evaluate, type Operations } from "@otter/runtime/effects";
import type { MailOperations } from "@otter/contracts/mail-operations";
import { providerFor } from "../providers/index.ts";
import * as mailStore from "../storage/mail-store.ts";
import { settleWrite } from "@otter/runtime/writes";
import * as mailSync from "../sync/mail-sync.ts";
import { aliasScope, restScope } from "../accounts/alias-mailboxes.ts";
import { asString, requiredMailbox, requiredString } from "./input.ts";

async function refreshLabels(accountId: string): Promise<void> {
  mailStore.upsertLabels(accountId, await providerFor(accountId).listLabels(accountId));
}

export const labels = {
  listLabels: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const owner = mailActivity(accountId);
      mailSync.syncAccount(accountId);
      const alias = asString(p?.alias);
      if (alias) {
        const scope = yield* attempt(() => aliasScope(accountId, alias));
        yield* evaluate(owner.assertActive);
        return mailStore.getAliasLabels(accountId, scope);
      }
      let labels = mailStore.getLabels(accountId);
      if (labels.length === 0) {
        labels = yield* attempt(() => providerFor(accountId).listLabels(accountId));
        yield* evaluate(owner.assertActive);
        mailStore.upsertLabels(accountId, labels);
      }
      // Outlook also marks unsent items outside its Drafts folder as drafts.
      if (mailStore.getSyncState(accountId).fullSyncDone) {
        const drafts = labels.find((label) => label.id === "DRAFT");
        if (drafts) Object.assign(drafts, mailStore.countLabel(accountId, "DRAFT"));
      }
      const rest = yield* attempt(() => restScope(accountId));
      yield* evaluate(owner.assertActive);
      return rest ? mailStore.withoutAliasMail(accountId, labels, rest) : labels;
    }),

  createLabel: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const name = yield* requiredString(p?.name, "name");
      // Gmail assigns the id, so this one waits; mirror it so the renderer's
      // refetch (served from the cache) keeps showing the new label.
      const label = yield* attempt(() => providerFor(accountId).createLabel(accountId, name));
      mailStore.putLabel(accountId, label);
      return label;
    }),

  updateLabel: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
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
      const revert = mailStore.editLabelLocally(accountId, labelId, { name, color });
      return yield* settleWrite(
        "gmail:updateLabel",
        attempt(() => providerFor(accountId).updateLabel(accountId, { labelId, name, color })).pipe(
          Effect.andThen(attempt(() => refreshLabels(accountId))),
        ),
        revert,
      );
    }),

  deleteLabel: (p) =>
    Effect.gen(function* () {
      const accountId = yield* requiredMailbox(p?.accountId);
      const labelId = yield* requiredString(p?.labelId, "labelId");
      const provider = providerFor(accountId);
      const revert =
        provider.capabilities.foldersAndCategories && labelId.startsWith("folder:")
          ? () => {}
          : mailStore.removeLabelLocally(accountId, labelId);
      return yield* settleWrite(
        "gmail:deleteLabel",
        attempt(() => provider.deleteLabel(accountId, labelId)).pipe(
          Effect.andThen(attempt(() => refreshLabels(accountId))),
        ),
        revert,
      );
    }),
} satisfies Partial<Operations<MailOperations>>;
