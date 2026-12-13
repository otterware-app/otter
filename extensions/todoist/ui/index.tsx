import type { UiExtension } from "@otter/otter-web/extension-kit";
import { CheckIcon, ListPlusIcon } from "lucide-react";

import { manifest } from "../manifest";
import { todoistStatus } from "./queries";
import { TodoistDialogs, addEmailToTodoist, browseTodoist } from "./dialogs";
import { TodoistSettingsPane } from "./settings";
import { TodoistIcon } from "./icon";

export default {
  manifest,
  Icon: TodoistIcon,
  messageActions: [
    {
      id: "todoist:add",
      label: "Add to Todoist",
      menuLabel: "Add to Todoist…",
      Icon: ListPlusIcon,
      toolbar: true,
      run: addEmailToTodoist,
    },
  ],
  commands: [
    {
      id: "todoist",
      title: "Browse Todoist tasks",
      keywords: "tasks projects complete todo",
      Icon: CheckIcon,
      run: browseTodoist,
    },
  ],
  Dialogs: TodoistDialogs,
  Settings: TodoistSettingsPane,
  connection: {
    provides: "Tasks",
    status: todoistStatus,
  },
} satisfies UiExtension;
