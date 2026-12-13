import { toast } from "@otter/ui/components/toast";
import type { MailLabel } from "../../client/types.ts";
import {
  captureKeybindingAccount,
  renameLabelKeybindings,
} from "@otter/otter-web/extension-kit/keybindings/store";
import { beforeEach, expect, it, vi } from "vite-plus/test";
import { deleteLabel, renameLabel } from "./label-changes";

vi.mock("@otter/otter-web/extension-kit/keybindings/store", () => ({
  captureKeybindingAccount: vi.fn(() => () => true),
  renameLabelKeybindings: vi.fn(),
}));
vi.mock("@otter/ui/components/toast", () => ({ toast: { error: vi.fn() } }));

const label: MailLabel = { id: "L1", name: "Team/Meetings", type: "user" };
beforeEach(() => vi.clearAllMocks());

function pendingWrite() {
  let accept!: () => void;
  const promise = new Promise<{ ok: boolean }>((resolve) => {
    accept = () => resolve({ ok: true });
  });
  return { promise, accept };
}

it("changes a label shortcut only after the backend accepts its new path", async () => {
  const write = pendingWrite();
  const update = vi.fn(() => write.promise);
  const rename = renameLabel(update, "one", label, "Work/Meetings", "move");
  expect(update).toHaveBeenCalledWith({ accountId: "one", labelId: "L1", name: "Work/Meetings" });
  expect(renameLabelKeybindings).not.toHaveBeenCalled();
  write.accept();
  await rename;
  expect(renameLabelKeybindings).toHaveBeenCalledWith("Team/Meetings", "Work/Meetings");
});

it("leaves shortcuts unchanged for failures or no-ops", async () => {
  const update = vi.fn(async () => ({ ok: false }));
  await renameLabel(update, "one", label, label.name, "rename");
  expect(update).not.toHaveBeenCalled();
  await renameLabel(update, "one", label, "New name", "rename");
  expect(renameLabelKeybindings).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledOnce();
});

it("keeps the selection if deletion fails", async () => {
  const onSelectLabel = vi.fn();
  const remove = vi.fn(async () => {
    throw new Error("offline");
  });
  await deleteLabel(remove, "one", label.id, () => ({ selectedLabelId: label.id, onSelectLabel }));
  expect(remove).toHaveBeenCalledWith({ accountId: "one", labelId: "L1" });
  expect(toast.error).toHaveBeenCalledOnce();
  expect(onSelectLabel).not.toHaveBeenCalled();
});

it("returns to Inbox only while the deleted label is still selected in the same mailbox", async () => {
  for (const next of [label.id, "SENT", null]) {
    const write = pendingWrite();
    const onSelectLabel = vi.fn();
    let selected: string | null = label.id;
    const pending = deleteLabel(
      () => write.promise,
      "one",
      label.id,
      () => (selected ? { selectedLabelId: selected, onSelectLabel } : null),
    );
    expect(onSelectLabel).not.toHaveBeenCalled();
    selected = next;
    write.accept();
    await pending;
    if (next === label.id) expect(onSelectLabel).toHaveBeenCalledWith("INBOX");
    else expect(onSelectLabel).not.toHaveBeenCalled();
  }
});

it("doesn't rename a later account's matching shortcut after a slow label update", async () => {
  const write = pendingWrite();
  let sameAccount = true;
  vi.mocked(captureKeybindingAccount).mockReturnValueOnce(() => sameAccount);
  const rename = renameLabel(() => write.promise, "one", label, "Private/Meetings", "rename");
  sameAccount = false;
  write.accept();
  await rename;
  expect(renameLabelKeybindings).not.toHaveBeenCalled();
});
