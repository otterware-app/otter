import { Account, Connections } from "./account.ts";
import { Accounting } from "./accounting.ts";
import { Agents, Chats, OpenClaw, Varys, Hermes } from "./agents.ts";
import { Calendar, Invitations } from "./calendar.ts";
import { ConnectedAgents, Desktop } from "./desktop.ts";
import { Drive } from "./drive.ts";
import { Mail } from "./mail.ts";
import { Todoist, Translation } from "./services.ts";
import { Settings } from "./settings.ts";
import { Catalog, ErrorReports, Keybindings, Preferences, Support } from "./support.ts";

export const Otter = Settings.merge(
  Account,
  Connections,
  Mail,
  Calendar,
  Invitations,
  Agents,
  Chats,
  OpenClaw,
  Varys,
  Hermes,
  Drive,
  Accounting,
  Todoist,
  Translation,
  Catalog,
  ErrorReports,
  Keybindings,
  Preferences,
  Support,
  ConnectedAgents,
);

export const Backend = Otter.merge(Desktop);
