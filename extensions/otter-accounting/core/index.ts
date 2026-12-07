import type { CreateEntry } from "@otter/contracts/accounting";
import { fromBase64, onOtterAccountChange, platform, runAsTask } from "@otter/core/extension-kit";
import type { CoreExtension } from "@otter/core/extension-kit";

import { manifest } from "../manifest.ts";
import * as accounting from "./accounting.ts";
import { accountingTools } from "./tools.ts";

type Params = Record<string, unknown> | undefined;

/** An id is a word: it goes into a path. What a call carries besides is Accounting's to check. */
function ref(value: unknown, what = "request"): string {
  if (typeof value !== "string" || !/^[\w-]{1,64}$/.test(value))
    throw new Error(`Invalid Otter Accounting ${what}.`);
  return value;
}
const workspace = (p: Params) => ref(p?.workspace, "workspace");
const query = (p: Params) =>
  p?.query && typeof p.query === "object" ? (p.query as Record<string, unknown>) : {};

export default {
  manifest,
  activate({ handle, registerTools }) {
    onOtterAccountChange(() => void accounting.accountChanged());
    platform().onResume(() => void accounting.flush());
    void accounting.flush();
    registerTools(accountingTools);

    const slow = (channel: string, work: (p: Params) => Promise<unknown>) =>
      handle(`otterAccounting:${channel}`, (params: unknown) => {
        const p = params as Params;
        return runAsTask(typeof p?.taskId === "string" ? p.taskId : undefined, () => work(p));
      });

    handle("otterAccounting:status", () => accounting.status());
    // Read from disk, so not a task.
    handle("otterAccounting:saved", (params: unknown) => {
      const p = params as Params;
      const what = p?.what;
      if (
        what !== "workspaces" &&
        what !== "overview" &&
        what !== "categories" &&
        what !== "entries"
      )
        throw new Error("Invalid Otter Accounting request.");
      return accounting.saved(what, what === "workspaces" ? "" : workspace(p), query(p));
    });
    handle("otterAccounting:waiting", (params: unknown) =>
      accounting.waiting(workspace(params as Params)),
    );
    handle("otterAccounting:discardWaiting", (params: unknown) =>
      accounting.discardWaiting(ref((params as Params)?.key)),
    );

    slow("workspaces", () => accounting.workspaces());
    slow("createWorkspace", (p) => accounting.createWorkspace(p?.input));
    slow("renameWorkspace", (p) => {
      if (typeof p?.name !== "string") throw new Error("Give it a name.");
      return accounting.renameWorkspace(workspace(p), p.name);
    });
    slow("deleteWorkspace", (p) => accounting.deleteWorkspace(workspace(p)));

    slow("overview", (p) => accounting.overview(workspace(p)));
    slow("categories", (p) => accounting.categories(workspace(p)));
    slow("entries", (p) => accounting.entries(workspace(p), query(p)));
    slow("entry", (p) => accounting.entry(workspace(p), ref(p?.id)));
    slow("imports", (p) => accounting.imports(workspace(p)));
    slow("history", (p) => accounting.history(workspace(p)));

    slow("createAccount", (p) => accounting.createAccount(workspace(p), p?.input));
    slow("updateAccount", (p) => accounting.updateAccount(workspace(p), ref(p?.id), p?.patch));
    slow("createCategory", (p) => accounting.createCategory(workspace(p), p?.input));
    slow("updateCategory", (p) => accounting.updateCategory(workspace(p), ref(p?.id), p?.patch));

    slow("addEntry", (p) => {
      const input = p?.input as CreateEntry | undefined;
      ref(input?.key);
      return accounting.addEntry(workspace(p), input!);
    });
    slow("amendEntry", (p) => accounting.amendEntry(workspace(p), ref(p?.id), p?.patch));
    slow("removeEntry", (p) => accounting.removeEntry(workspace(p), ref(p?.id)));
    slow("annotate", (p) => {
      if (!Array.isArray(p?.ids)) throw new Error("Invalid Otter Accounting request.");
      return accounting.annotate(
        workspace(p),
        p.ids.map((id) => ref(id)),
        p.set,
      );
    });

    slow("previewImport", (p) => accounting.previewImport(workspace(p), p?.input));
    slow("importLines", (p) => accounting.importLines(workspace(p), p?.input));
    slow("proofs", (p) => accounting.proofs(workspace(p), p?.unmatched === true));
    slow("addProof", (p) => {
      if (
        typeof p?.name !== "string" ||
        typeof p.base64 !== "string" ||
        p.base64.length > 36_000_000
      )
        throw new Error("Invalid file.");
      return accounting.addProof(
        workspace(p),
        {
          name: p.name.slice(0, 255),
          type: typeof p.type === "string" ? p.type.slice(0, 200) : "",
          bytes: fromBase64(p.base64),
        },
        { entryId: p.entryId === undefined ? undefined : ref(p.entryId) },
      );
    });
    slow("proofFromMessage", (p) => {
      const text = (value: unknown) =>
        typeof value === "string" && value.length > 0 && value.length <= 2000 ? value : undefined;
      const accountId = text(p?.accountId);
      const messageId = text(p?.messageId);
      if (!accountId || !messageId) throw new Error("Invalid Otter Accounting request.");
      return accounting.proofFromMessage(
        workspace(p),
        { accountId, messageId, attachmentId: text(p?.attachmentId) },
        p?.entryId === undefined ? undefined : ref(p.entryId),
      );
    });
    slow("openProof", (p) =>
      accounting.openProof(
        workspace(p),
        ref(p?.id),
        typeof p?.name === "string" ? p.name.slice(0, 255) : "proof",
      ),
    );
    slow("removeProof", (p) => accounting.removeProof(workspace(p), ref(p?.id)));
    slow("describeProof", (p) => accounting.describeProof(workspace(p), ref(p?.id), p?.says));
    slow("proofMatches", (p) => accounting.proofMatches(workspace(p)));
    slow("matchProofs", (p) => accounting.matchProofs(workspace(p), p?.pairs));
    slow("tabs", (p) => accounting.tabs(workspace(p)));
    slow("createTab", (p) => accounting.createTab(workspace(p), p?.input));
    slow("updateTab", (p) => accounting.updateTab(workspace(p), ref(p?.id), p?.patch));
    slow("forecast", (p) => accounting.forecast(workspace(p)));
    slow("setRecurring", (p) => accounting.setRecurring(workspace(p), ref(p?.id), p?.off === true));
    slow("bankApplication", () => accounting.bankApplication());
    slow("setBankApplication", (p) => accounting.setBankApplication(p?.input));
    slow("removeBankApplication", () => accounting.removeBankApplication());
    slow("banks", (p) => {
      if (typeof p?.country !== "string" || !/^[A-Z]{2}$/.test(p.country))
        throw new Error("Choose a country.");
      return accounting.banks(workspace(p), p.country);
    });
    slow("feeds", (p) => accounting.feeds(workspace(p)));
    slow("connectBank", (p) => accounting.connectBank(workspace(p), p?.input));
    slow("syncFeeds", (p) =>
      accounting.syncFeeds(workspace(p), p?.id === undefined ? undefined : ref(p.id)),
    );
    slow("disconnectBank", (p) => accounting.disconnectBank(workspace(p), ref(p?.id)));
    slow("rules", (p) => accounting.rules(workspace(p)));
    slow("previewRule", (p) => accounting.previewRule(workspace(p), p?.match));
    slow("createRule", (p) => accounting.createRule(workspace(p), p?.input));
    slow("removeRule", (p) => accounting.removeRule(workspace(p), ref(p?.id)));
    slow("transfers", (p) => accounting.transfers(workspace(p)));
    slow("pairTransfers", (p) => {
      if (!Array.isArray(p?.pairs)) throw new Error("Invalid Otter Accounting request.");
      return accounting.pairTransfers(
        workspace(p),
        p.pairs.map((pair: unknown[]) => [ref(pair?.[0]), ref(pair?.[1])]),
      );
    });
    slow("unpairTransfer", (p) => accounting.unpairTransfer(workspace(p), ref(p?.id)));
    slow("addCounterpart", (p) =>
      accounting.addCounterpart(workspace(p), ref(p?.id), ref(p?.accountId)),
    );
    slow("undo", (p) => accounting.undo(workspace(p), ref(p?.batch)));
    slow("exportFile", (p) => accounting.exportFile(workspace(p), query(p)));
  },
} satisfies CoreExtension;
