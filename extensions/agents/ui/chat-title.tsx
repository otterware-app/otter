import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import type { Conversation } from "../client/chat-store.ts";
import { regenerateChatTitle, renameChatAs } from "../client/chat-actions.ts";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@otter/ui/components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@otter/ui/components/dropdown-menu";
import { cn } from "@otter/ui/lib/utils";
import { AgentAvatar } from "./agent-providers";
import { openClawAgentId, useAgentProviders } from "../client/agent-providers.ts";

/** A chat's title in a header: double-click to rename, right-click to rename or regenerate it.
 *  With a `menu`, a click opens it instead, and double-click doesn't rename. */
export function ChatTitle({
  chat,
  className,
  menu,
}: {
  chat: Conversation;
  className?: string;
  menu?: ReactNode;
}) {
  const providers = useAgentProviders().data?.providers ?? [];
  const titles = Boolean(providers.find((p) => p.id === chat.provider)?.titles);
  const [renaming, setRenaming] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const avatar = <AgentAvatar id={chat.provider} agent={openClawAgentId(chat.sessionId)} />;
  if (renaming)
    return (
      <span className={cn("no-drag flex min-w-0 flex-1 items-center gap-1.5", className)}>
        {avatar}
        <TitleInput
          title={chat.title}
          onDone={(title) => {
            setRenaming(false);
            if (title !== null) renameChatAs(chat.id, title, titles);
          }}
        />
      </span>
    );
  return (
    <span className="flex min-w-0 flex-1">
      <ContextMenu>
        {menu ? (
          <DropdownMenu>
            <ContextMenuTrigger
              render={
                <DropdownMenuTrigger
                  render={
                    <TitleMenuButton
                      avatar={avatar}
                      className={cn(regenerating && "opacity-55", className)}
                    />
                  }
                />
              }
            >
              {chat.title}
            </ContextMenuTrigger>
            <DropdownMenuContent>{menu}</DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <ContextMenuTrigger
            render={
              <span
                onDoubleClick={(e) => {
                  e.preventDefault();
                  setRenaming(true);
                }}
              />
            }
            className={cn(
              "no-drag flex min-w-0 cursor-default items-center gap-1.5",
              regenerating && "opacity-55",
              className,
            )}
          >
            {avatar}
            <span className="truncate">{chat.title}</span>
          </ContextMenuTrigger>
        )}
        <ContextMenuContent>
          <ContextMenuItem onClick={() => setRenaming(true)}>Rename</ContextMenuItem>
          {titles && chat.sessionId ? (
            <ContextMenuItem
              disabled={regenerating}
              onClick={() => {
                setRegenerating(true);
                void regenerateChatTitle(chat.id).finally(() => setRegenerating(false));
              }}
            >
              {regenerating ? "Regenerating…" : "Regenerate title"}
            </ContextMenuItem>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
    </span>
  );
}

/** A header's title that opens a menu. */
export function TitleMenuButton({
  avatar,
  className,
  children,
  ...props
}: ComponentProps<"button"> & { avatar?: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "no-drag -ms-2 flex h-8 min-w-0 cursor-pointer items-center gap-1.5 rounded-pill px-2 outline-none hover:bg-foreground/[0.06] focus-visible:ring-2 focus-visible:ring-focus-ring data-popup-open:bg-foreground/[0.06]",
        className,
      )}
    >
      {avatar ?? <AgentAvatar />}
      <span className="min-w-0 truncate">{children}</span>
      <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
    </button>
  );
}

/** Mounted only while renaming; Enter and Escape unmount it, and that blur mustn't save again. */
export function TitleInput({
  title,
  onDone,
}: {
  title: string;
  onDone: (title: string | null) => void;
}) {
  const [value, setValue] = useState(title);
  const done = useRef(false);
  const finish = (title: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(title);
  };
  return (
    <input
      autoFocus
      value={value}
      dir="auto"
      aria-label="Chat title"
      onChange={(e) => setValue(e.target.value)}
      onFocus={(e) => e.currentTarget.select()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") {
          e.preventDefault();
          finish(value);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
      onBlur={() => finish(value)}
      className="-my-px min-w-0 flex-1 rounded-sm border border-input bg-card px-1 text-sm text-card-foreground outline-none focus:border-foreground"
    />
  );
}
