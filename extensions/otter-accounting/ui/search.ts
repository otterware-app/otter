import { toast } from "@otter/ui/components/toast";
import type { QueryClient } from "@tanstack/react-query";
import { captureAccountingSession, errorText } from "../shared/hooks";
import type { PaletteCommand, PaletteSearch } from "@otter/otter-web/extension-kit";
import { PlusIcon, ReceiptTextIcon, UploadIcon } from "lucide-react";

import { accountingApi } from "../shared/api";
import { currentWorkspace, locationOf, shortDay } from "../shared/filters";
import { formatMoney } from "../shared/money";
import { openDialog, pendingDialog } from "./dialog-state";

type Opener = { client: QueryClient; open: (location: string, item: string | null) => void };
let opener: Opener | null = null;
export function bindAccountingOpener(next: Opener) {
  opener = next;
  return () => {
    if (opener === next) opener = null;
  };
}

export const paletteSearch: PaletteSearch = {
  label: "Accounting",
  search: async (query) => {
    const target = opener;
    if (!target) return [];
    const session = captureAccountingSession(target.client);
    const current = () => session() && target === opener;
    if (!(await accountingApi.status()).connected || !current()) return [];
    const workspaces = await accountingApi.workspaces();
    if (!current()) return [];
    const found = await Promise.all(
      workspaces.map(async (workspace) =>
        (await accountingApi.entries(workspace.id, { q: query, limit: 5 })).data.map((entry) => ({
          id: `otter-accounting:${workspace.id}:${entry.id}`,
          title: entry.merchant ?? entry.counterparty ?? entry.description,
          description: `${formatMoney(entry.amountMinor, entry.currency, true)} · ${shortDay(entry.bookedOn)} · ${workspace.name}`,
          Icon: ReceiptTextIcon,
          run: () => {
            if (current()) target.open(locationOf(workspace.id), entry.id);
          },
        })),
      ),
    );
    return current() ? found.flat() : [];
  },
};

async function open(type: "entry" | "import") {
  if (!opener) return;
  const target = opener;
  const session = captureAccountingSession(target.client);
  const current = () => session() && target === opener;
  const pending = pendingDialog();
  try {
    const workspace = currentWorkspace(
      (await accountingApi.workspaces()).filter((workspace) => workspace.role !== "viewer"),
      {
        workspace: null,
        account: null,
        forecast: false,
      },
    );
    if (current() && pending() && workspace) openDialog({ type, workspace });
  } catch (error) {
    if (current() && pending()) toast.error(errorText(error));
  }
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
