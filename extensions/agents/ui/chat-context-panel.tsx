import { useNow } from "../client/chat-shelves.ts";
import { useShallow } from "zustand/react/shallow";
import { chatPage, useBrowser } from "@otter/extension-browser/ui/store";
import { useState, type RefObject } from "react";
import {
  ClockIcon,
  CopyIcon,
  CornerLeftUpIcon,
  FileIcon,
  FilePenLineIcon,
  GlobeIcon,
  ListTodoIcon,
  MailIcon,
  MessagesSquareIcon,
} from "lucide-react";
import type { ChatTab } from "@otter/contracts/chats";

import { Popover, PopoverPopup, PopoverTrigger } from "@otter/ui/components/popover";
import { AgentAvatar } from "./agent-providers";
import { keyOf, useScheduledTasks } from "../client/agent-scheduled.ts";
import { relatedLine, useRelatedSessions } from "../client/agent-sessions.ts";
import { isOpenTab, openServerSession, type Conversation } from "../client/chat-store.ts";
import {
  DETAILS_SHOWN,
  chatDetails,
  chatTasks,
  tabTitle,
  taskLine,
} from "../client/chat-details.ts";
import { toast } from "@otter/ui/components/toast";
import { HintTooltip } from "@otter/ui/components/tooltip";
import { IconButton } from "@otter/ui/components/button";
import { cn } from "@otter/ui/lib/utils";
import { useChatProvider } from "../client/agent-providers.ts";

export const TAB_ICONS = {
  thread: MailIcon,
  draft: FilePenLineIcon,
  page: GlobeIcon,
  file: FileIcon,
};

type DetailsProps = {
  convo: Conversation;
  onOpen: (tab: ChatTab) => void;
  /** Opens one of the agent's scheduled tasks in Scheduled. */
  onOpenTask: (key: string) => void;
  onShowChat: (chatId: string) => void;
};

/**
 * The chat's details: a popover, or with `docked`, a button that shows or hides them beside the
 * chat (`ChatDetailsDock`).
 */
export function ChatContextButton({
  docked,
  shown,
  onToggle,
  anchor,
  ...props
}: DetailsProps & {
  docked?: boolean;
  shown?: boolean;
  onToggle?: () => void;
  /** The bar the popover hangs from, in its corner where the docked details sit. */
  anchor?: RefObject<HTMLElement | null>;
}) {
  const [open, setOpen] = useState(false);
  if (docked)
    return (
      <HintTooltip label={shown ? "Hide chat details" : "Chat details"} side="bottom">
        <IconButton
          label="Chat details"
          aria-pressed={shown}
          active={shown}
          onClick={onToggle}
          className="no-drag"
        >
          <ListTodoIcon />
        </IconButton>
      </HintTooltip>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <HintTooltip label="Chat details" side="bottom">
        <PopoverTrigger
          render={<IconButton label="Chat details" active={open} className="no-drag" />}
        >
          <ListTodoIcon />
        </PopoverTrigger>
      </HintTooltip>
      <PopoverPopup
        align="end"
        width="md"
        anchor={anchor}
        sideOffset={anchor ? 12 : undefined}
        alignOffset={anchor ? 12 : undefined}
      >
        <ChatDetails
          {...props}
          onOpen={(tab) => {
            setOpen(false);
            props.onOpen(tab);
          }}
          onOpenTask={(key) => {
            setOpen(false);
            props.onOpenTask(key);
          }}
          onShowChat={(chatId) => {
            setOpen(false);
            props.onShowChat(chatId);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}

/** The details kept open beside the chat, where they leave its messages clear. */
export function ChatDetailsDock(props: DetailsProps) {
  return (
    <aside
      aria-label="Chat details"
      className="dropdown-glass min-h-0 overflow-y-auto rounded-2xl p-4 text-popover-foreground shadow-overlay"
    >
      <ChatDetails {...props} />
    </aside>
  );
}

/** Where its open pages are now: a page moves on (a redirect, a link) from the address it opened at. */
function useLivePages(convo: Conversation): Conversation {
  const pages = useBrowser(useShallow((s) => s.tabs.filter((t) => t.chatId === convo.id)));
  if (pages.length === 0) return convo;
  const tabs = convo.tabs.map((tab): ChatTab => {
    const page = tab.ref.kind === "page" ? chatPage(pages, convo.id, tab.id) : undefined;
    if (!page?.url) return tab;
    return { ...tab, title: page.title || tab.title, ref: { kind: "page", url: page.url } };
  });
  return { ...convo, tabs };
}

/** The chat's context: the agent and session it runs in, and what it made and used, closed tabs included. */
function ChatDetails({ convo, onOpen, onOpenTask, onShowChat }: DetailsProps) {
  const { agent, agentName, about, outputs, sources } = chatDetails(
    useLivePages(convo),
    useChatProvider(convo),
  );
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-center gap-2">
        <AgentAvatar id={convo.provider} agent={agent} className="size-5" />
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="truncate font-medium text-foreground">{agentName}</span>
          {about ? <span className="truncate text-xs text-muted-foreground">{about}</span> : null}
        </div>
        {convo.sessionId ? (
          <HintTooltip label="Copy session ID" side="bottom">
            <IconButton
              label="Copy session ID"
              className="-mr-1.5"
              onClick={() =>
                void navigator.clipboard.writeText(convo.sessionId ?? "").then(
                  () => toast.success("Session ID copied"),
                  () => toast.error("Couldn't copy the session ID"),
                )
              }
            >
              <CopyIcon />
            </IconButton>
          </HintTooltip>
        ) : null}
      </div>
      <RelatedSection convo={convo} onShowChat={onShowChat} />
      {convo.sessionId ? (
        <ScheduledSection sessionId={convo.sessionId} onOpen={onOpenTask} />
      ) : null}
      <TabSection title="Outputs" empty="Nothing made yet" tabs={outputs} onOpen={onOpen} />
      <TabSection title="Sources" empty="Nothing read yet" tabs={sources} onOpen={onOpen} />
    </div>
  );
}

const sectionClass = "flex flex-col gap-0.5 border-t pt-3";
const headingClass = "pb-1.5 text-sm font-medium text-muted-foreground";
/** Lined up with the headings; the hover reaches out past them. */
const rowClass =
  "-mx-2 flex min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-left outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-focus-ring";

function TabSection({
  title,
  empty,
  tabs,
  onOpen,
}: {
  title: string;
  empty: string;
  tabs: ChatTab[];
  onOpen: (tab: ChatTab) => void;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? tabs : tabs.slice(0, DETAILS_SHOWN);
  return (
    <section className={sectionClass}>
      <h3 className={headingClass}>{title}</h3>
      {tabs.length === 0 ? <p className="text-faint-foreground">{empty}</p> : null}
      {shown.map((tab) => {
        const Icon = TAB_ICONS[tab.ref.kind];
        const detail = tab.ref.kind === "page" ? tab.ref.url : undefined;
        return (
          <button
            key={tab.id}
            type="button"
            title={detail ? `${tab.title}\n${detail}` : tab.title}
            onClick={() => onOpen(tab)}
            className={cn(rowClass, isOpenTab(tab) ? "text-foreground" : "text-muted-foreground")}
          >
            <Icon className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{tabTitle(tab)}</span>
          </button>
        );
      })}
      {tabs.length > DETAILS_SHOWN ? (
        <button
          type="button"
          onClick={() => setAll(!all)}
          className={cn(rowClass, "text-muted-foreground hover:text-foreground")}
        >
          {all ? "Show fewer" : `View all ${tabs.length}`}
        </button>
      ) : null}
    </section>
  );
}

/** The chats that started this one, and that it started. */
function RelatedSection({ convo, onShowChat }: Pick<DetailsProps, "convo" | "onShowChat">) {
  const sessions = useRelatedSessions(convo);
  const { name } = useChatProvider(convo);
  if (sessions.length === 0) return null;
  return (
    <section className={sectionClass}>
      <h3 className={headingClass}>Related chats</h3>
      {sessions.map((session) => {
        const Icon = session.relation === "parent" ? CornerLeftUpIcon : MessagesSquareIcon;
        return (
          <button
            key={session.id}
            type="button"
            onClick={() => {
              const chat = openServerSession(session, convo.provider, name);
              if (chat) onShowChat(chat);
            }}
            className={cn(rowClass, "items-start")}
          >
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-foreground">{session.title ?? "Untitled chat"}</span>
              <span className="truncate text-xs text-muted-foreground">{relatedLine(session)}</span>
            </span>
          </button>
        );
      })}
    </section>
  );
}

/** What the agent runs on a schedule for this chat: made in it, or posting to it. */
function ScheduledSection({
  sessionId,
  onOpen,
}: {
  sessionId: string;
  onOpen: (key: string) => void;
}) {
  const { data } = useScheduledTasks("live");
  const tasks = chatTasks(data ?? [], sessionId);
  const now = useNow(30_000);
  if (tasks.length === 0) return null;
  return (
    <section className={sectionClass}>
      <h3 className={headingClass}>Scheduled</h3>
      {tasks.map((task) => (
        <button
          key={keyOf(task)}
          type="button"
          onClick={() => onOpen(keyOf(task))}
          className={cn(rowClass, "items-start")}
        >
          <ClockIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-col">
            <span className="truncate text-foreground">{task.name}</span>
            <span className="truncate text-xs text-muted-foreground">{taskLine(task, now)}</span>
          </span>
        </button>
      ))}
    </section>
  );
}
