import type { PaletteCommand, PaletteSearch } from "@otter/otter-web/extension-kit";
import { PlusIcon, ReceiptTextIcon, UploadIcon } from "lucide-react";

import { accountingApi } from "../shared/api";
import { currentWorkspace, locationOf, shortDay } from "../shared/filters";
import { formatMoney } from "../shared/money";
import { openDialog } from "./actions";

let opener: ((location: string, item: string | null) => void) | null = null;
export function setAccountingOpener(open: typeof opener) {
  opener = open;
}

export const paletteSearch: PaletteSearch = {
  label: "Accounting",
  search: async (query) => {
    if (!(await accountingApi.status()).connected) return [];
    const found = await Promise.all(
      (await accountingApi.workspaces()).map(async (workspace) =>
        (await accountingApi.entries(workspace.id, { q: query, limit: 5 })).data.map((entry) => ({
          id: `otter-accounting:${entry.id}`,
          title: entry.merchant ?? entry.counterparty ?? entry.description,
          description: `${formatMoney(entry.amountMinor, entry.currency, true)} · ${shortDay(entry.bookedOn)} · ${workspace.name}`,
          Icon: ReceiptTextIcon,
          run: () => opener?.(locationOf(workspace.id), entry.id),
        })),
      ),
    );
    return found.flat();
  },
};

/** ⌘K is in no workspace: its dialogs open in the user's Personal one. */
async function open(type: "entry" | "import") {
  const workspace = currentWorkspace(await accountingApi.workspaces(), {
    workspace: null,
    account: null,
    forecast: false,
  });
  if (workspace) openDialog({ type, workspace });
}

export const commands: PaletteCommand[] = [
  {
    id: "otter-accounting:add-entry",
    title: "Add an entry to Accounting",
    keywords: "cash expense money spent ledger",
    Icon: PlusIcon,
    run: () => void open("entry"),
  },
  {
    id: "otter-accounting:import",
    title: "Import a bank statement",
    keywords: "accounting csv excel coda ledger",
    Icon: UploadIcon,
    run: () => void open("import"),
  },
];
