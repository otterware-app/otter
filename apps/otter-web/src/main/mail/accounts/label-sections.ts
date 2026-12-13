import type { MailLabel } from "@otter/client/mail/types";
import { buildLabelTree } from "@otter/client/mail/label-tree";
import type { MailCapabilities } from "@otter/contracts";

export function labelNoun(capabilities: MailCapabilities, label?: MailLabel) {
  if (label?.id.startsWith("folder:")) return "Folder";
  return capabilities.foldersAndCategories
    ? "Category"
    : capabilities.multipleLabels
      ? "Label"
      : "Folder";
}

export function labelSections(labels: MailLabel[], capabilities: MailCapabilities) {
  const user = labels.filter((label) => label.type === "user");
  if (!capabilities.foldersAndCategories) {
    return [
      {
        title: labelNoun(capabilities) + "s",
        nodes: buildLabelTree(user),
        nested: true,
        create: true,
      },
    ];
  }
  const folders = user.filter((label) => label.id.startsWith("folder:"));
  const categories = user.filter((label) => !label.id.startsWith("folder:"));
  return [
    { title: "Folders", nodes: buildLabelTree(folders), nested: true, create: false },
    {
      title: "Categories",
      nodes: categories
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((label) => ({ key: label.id, segment: label.name, label, children: [] })),
      nested: false,
      create: true,
    },
  ];
}
