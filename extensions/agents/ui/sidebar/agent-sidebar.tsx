import { useState } from "react";
import { DndContext } from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { CalendarClockIcon, CircleAlertIcon, SquarePenIcon } from "lucide-react";
import { SCHEDULED_TASKS } from "../scheduled/navigation";
import { scheduledSummary, useScheduledTasks } from "../../client/agent-scheduled.ts";
import { listItemId } from "./drag";
import { SortableRow } from "./chat-list";
import { SidebarAction, sidebarRowClassName, SidebarBody } from "@otter/ui/components/sidebar";
import { PLACE } from "@otter/otter-web/extension-kit/place-menu";
import { cn } from "@otter/ui/lib/utils";
import { AgentFilter } from "./agent-filter";
import { ChatRow, useChatTitles } from "./chat-row";
import { ChatSearchInput, ChatSearchResults, useChatSearch } from "./chat-search";
import { DraftRow } from "./draft-row";
import { SessionsDialog } from "./sessions-dialog";
import { ShelfMarker } from "./shelf-marker";
import { useShelfList } from "./use-shelf-list";
import { useSidebarChats } from "./use-sidebar-chats";
import { useSidebarDrag } from "./use-sidebar-drag";

export function AgentSidebar({
  chatId,
  onSelect,
  onNewChat,
}: {
  chatId: string;
  onSelect: (chatId: string) => void;
  onNewChat: () => void;
}) {
  const {
    now,
    shelves,
    row,
    shown,
    onNewChatPage,
    newDrafts,
    drafts,
    saving,
    setHeld,
    agents,
    filter,
    pickAgent,
    agentName,
  } = useSidebarChats(chatId);
  const search = useChatSearch(shown, now, onSelect);
  const list = useShelfList(shelves, chatId);
  const { context, attachList, drag, sortingStrategy } = useSidebarDrag(
    list,
    now,
    newDrafts.length,
    setHeld,
  );
  const [finding, setFinding] = useState(false);
  const editor = useChatTitles();
  const empty = newDrafts.length === 0 && list.items.length === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col pt-(--sidebar-content-inset)">
        <SidebarAction
          icon={<SquarePenIcon />}
          label="New chat"
          selected={onNewChatPage}
          {...PLACE}
          onClick={onNewChat}
        />
        <ScheduledRow
          selected={chatId === SCHEDULED_TASKS}
          onSelect={() => onSelect(SCHEDULED_TASKS)}
        />
        <div className="flex items-center gap-1 px-(--sidebar-content-inset) pt-(--workspace-gap) pb-1">
          <ChatSearchInput search={search} />
          <AgentFilter
            agents={agents}
            filter={filter}
            pickAgent={pickAgent}
            agentName={agentName}
            onFindSessions={() => setFinding(true)}
          />
        </div>
        {finding ? <SessionsDialog onClose={() => setFinding(false)} onSelect={onSelect} /> : null}
      </div>
      <SidebarBody contentClassName="flex flex-col" flushBottom>
        {search.searching ? (
          <ChatSearchResults
            search={search}
            chatId={chatId}
            now={now}
            settled={shelves.settled}
            agentName={agentName}
          />
        ) : empty ? (
          <p className="px-(--sidebar-row-content-inset) py-1.5 text-body text-sidebar-muted-foreground">
            {filter ? "No chats match." : "Chats you start show up here."}
          </p>
        ) : (
          <DndContext {...context}>
            <SortableContext items={list.items.map(listItemId)} strategy={sortingStrategy}>
              <ul
                ref={attachList}
                role="presentation"
                className={cn(
                  "relative flex flex-1 flex-col gap-px",
                  drag.sweep !== null && "**:pointer-events-none",
                  // The projected rows extend the scroll range; a range that shrinks as the target
                  // changes would clamp scrollTop and flip the target under a still pointer.
                  drag.from !== null &&
                    "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-30 after:h-px after:content-['']",
                )}
              >
                {newDrafts.map((chat) => (
                  <DraftRow
                    key={chat.id}
                    chat={chat}
                    draft={drafts[chat.id]!}
                    selected={chatId === chat.id}
                    onSelect={onSelect}
                    agentName={agentName}
                  />
                ))}
                {list.items.map((item) =>
                  item.kind === "marker" ? (
                    <ShelfMarker key={item.marker} marker={item.marker} list={list} drag={drag} />
                  ) : (
                    <SortableRow
                      key={item.id}
                      id={item.id}
                      disabled={editor.editing === item.id || saving}
                      className={
                        item.shelf === "pinned" || item.shelf === "active" ? "py-0.5" : undefined
                      }
                    >
                      {(dragging) => (
                        <ChatRow
                          summary={row(item.id)}
                          shelf={item.shelf}
                          dragging={dragging}
                          drag={drag}
                          editor={editor}
                          now={now}
                          onSelect={onSelect}
                        />
                      )}
                    </SortableRow>
                  ),
                )}
                {list.moreCount > 0 ? (
                  <li className="list-none">
                    <button
                      type="button"
                      onClick={() => drag.toggleShelf(list.showMore)}
                      className="flex h-9 w-full cursor-pointer items-center rounded-lg px-(--sidebar-row-content-inset) text-left text-sm text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-focus-ring"
                    >
                      Show {list.moreCount} more
                    </button>
                  </li>
                ) : null}
              </ul>
            </SortableContext>
          </DndContext>
        )}
      </SidebarBody>
    </div>
  );
}

function ScheduledRow({ selected, onSelect }: { selected: boolean; onSelect: () => void }) {
  const { active, failing } = scheduledSummary(useScheduledTasks().data ?? []);
  return (
    <div className="flex shrink-0 flex-col px-(--sidebar-content-inset)">
      <button
        type="button"
        onClick={onSelect}
        {...PLACE}
        aria-current={selected ? "page" : undefined}
        className={cn(
          sidebarRowClassName,
          "px-(--sidebar-row-content-inset)",
          selected
            ? "bg-sidebar-row-selected text-sidebar-foreground"
            : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
        )}
      >
        <CalendarClockIcon aria-hidden className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">Scheduled</span>
        {failing ? (
          <CircleAlertIcon
            aria-label="One isn't working"
            className="size-3.5 shrink-0 text-warning-foreground"
          />
        ) : null}
        {active > 0 ? (
          <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground/70">
            {active}
          </span>
        ) : null}
      </button>
    </div>
  );
}
