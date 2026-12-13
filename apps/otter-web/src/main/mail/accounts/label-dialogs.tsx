import { Dialog } from "@otter/ui/components/dialog";
import { Field } from "@otter/ui/components/field";
import { Input } from "@otter/ui/components/input";
import { Text } from "@otter/ui/components/text";
import { LabelShortcutDialog } from "../../settings/label-shortcut-dialog";
import { labelNoun } from "./label-sections";
import type { LabelActions } from "./use-label-actions";

const GMAIL_LABEL_COLORS: { backgroundColor: string; textColor: string }[] = [
  { backgroundColor: "#fb4c2f", textColor: "#ffffff" },
  { backgroundColor: "#cc3a21", textColor: "#ffffff" },
  { backgroundColor: "#efa093", textColor: "#000000" },
  { backgroundColor: "#ff7537", textColor: "#ffffff" },
  { backgroundColor: "#ffad47", textColor: "#000000" },
  { backgroundColor: "#ffd6a2", textColor: "#000000" },
  { backgroundColor: "#fad165", textColor: "#000000" },
  { backgroundColor: "#fcda83", textColor: "#000000" },
  { backgroundColor: "#16a766", textColor: "#ffffff" },
  { backgroundColor: "#149e60", textColor: "#ffffff" },
  { backgroundColor: "#43d692", textColor: "#000000" },
  { backgroundColor: "#89d3b2", textColor: "#000000" },
  { backgroundColor: "#4a86e8", textColor: "#ffffff" },
  { backgroundColor: "#3c78d8", textColor: "#ffffff" },
  { backgroundColor: "#285bac", textColor: "#ffffff" },
  { backgroundColor: "#a4c2f4", textColor: "#000000" },
  { backgroundColor: "#a479e2", textColor: "#ffffff" },
  { backgroundColor: "#8e63ce", textColor: "#ffffff" },
  { backgroundColor: "#b99aff", textColor: "#000000" },
  { backgroundColor: "#f691b3", textColor: "#000000" },
  { backgroundColor: "#e07798", textColor: "#ffffff" },
  { backgroundColor: "#666666", textColor: "#ffffff" },
  { backgroundColor: "#999999", textColor: "#ffffff" },
  { backgroundColor: "#cccccc", textColor: "#000000" },
];

export function LabelDialogs({
  edit,
  setEdit,
  capabilities,
  creating,
  close,
  confirm,
  pickColor,
}: LabelActions["dialog"]) {
  const name = edit?.kind === "create" || edit?.kind === "rename" ? edit : null;
  const rename = name?.kind === "rename";
  const colorTarget = edit?.kind === "color" ? edit.label : null;
  const deleteTarget = edit?.kind === "delete" ? edit.label : null;
  const onOpenChange = (open: boolean) => {
    if (!open) close();
  };
  return (
    <>
      <Dialog
        open={name !== null}
        onOpenChange={onOpenChange}
        title={
          rename
            ? `Rename ${labelNoun(capabilities, name.label)}`
            : `New ${labelNoun(capabilities)}`
        }
        confirmLabel={rename ? "Rename" : "Create"}
        confirmDisabled={!name?.value.trim() || (!rename && creating)}
        onConfirm={confirm}
      >
        <Field label="Name" orientation="vertical">
          <Input
            value={name?.value ?? ""}
            onChange={(e) => name && setEdit({ ...name, value: e.target.value })}
            placeholder={rename ? "e.g. 90 Ops/alerts" : "e.g. 04 Follow-up"}
            autoFocus
          />
        </Field>
        {rename && !name.label.id.startsWith("category:") ? (
          <Text variant="mini" color="tertiary">
            Use / to nest, e.g. "90 Ops/alerts". Nested labels move along.
          </Text>
        ) : null}
      </Dialog>
      <Dialog
        open={colorTarget != null}
        onOpenChange={onOpenChange}
        title={colorTarget ? `Color for "${colorTarget.name.split("/").pop()}"` : "Label Color"}
      >
        <div className="grid grid-cols-8 gap-2 py-1">
          {GMAIL_LABEL_COLORS.map((color) => (
            <button
              key={color.backgroundColor}
              type="button"
              aria-label={`Use ${color.backgroundColor}`}
              onClick={() => pickColor(color)}
              className={[
                "size-6 rounded-full",
                colorTarget?.color?.backgroundColor === color.backgroundColor
                  ? "ring-2 ring-accent ring-offset-1"
                  : "hover:ring-2 hover:ring-input",
              ].join(" ")}
              style={{ backgroundColor: color.backgroundColor }}
            />
          ))}
        </div>
      </Dialog>

      <Dialog
        open={deleteTarget != null}
        onOpenChange={onOpenChange}
        title={`Delete ${labelNoun(capabilities, deleteTarget ?? undefined)}`}
        confirmLabel="Delete"
        confirmVariant="primary"
        onConfirm={confirm}
      >
        <Text variant="small">
          {deleteTarget?.id.startsWith("folder:")
            ? `Delete "${deleteTarget.name}"? The folder and the mail inside it move to Deleted Items.`
            : capabilities.multipleLabels
              ? `Delete "${deleteTarget?.name}"? It is removed from every message; the messages themselves and any nested labels are kept.`
              : `Delete "${deleteTarget?.name}"? Its mail moves to Archive.`}
        </Text>
      </Dialog>

      <LabelShortcutDialog
        labelName={edit?.kind === "shortcut" ? edit.label.name : null}
        onClose={close}
      />
    </>
  );
}
