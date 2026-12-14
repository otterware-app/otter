import { useHandlers, useLatest } from "@otter/client/use-latest";
import type React from "react";
import { useLayoutEffect, useEffect, useMemo, useRef, useState } from "react";
import {
  OPEN_MESSAGES_WITH_ARROWS,
  GROUP_MESSAGES_BY_DAY,
  useInterfaceToggle,
} from "@otter/otter-web/extension-kit/theme/interface-settings";
import { useThreads } from "../client/hooks.ts";
import { isTypingTarget } from "@otter/otter-web/extension-kit/keybindings/targets";
import { useCommandHandlers } from "@otter/otter-web/extension-kit/keybindings/dispatch";
import type { MessageSummary } from "../client/types.ts";
import { type MessageDay } from "../client/rows.ts";
import { pickAdvanceTarget } from "../client/advance-direction.ts";
import { isModClick } from "@otter/otter-web/extension-kit/keybindings/keys";

import {
  adjacentMessage,
  emptySelection,
  extendRange,
  rowKey,
  selectRange,
  toggleRow,
  withoutRows,
} from "./list-selection";
import { rowTarget } from "./triage";
import type { Triage } from "./use-triage";
import { listEntries, threadKey } from "./virtual-list";

export type ListNavigationProps = {
  accountId: string;
  alias?: string;
  selectedAccountId: string | null;
  selectedMessageId: string | null;
  focusedMessageId: string | null;
  onSelectMessage: (
    messageId: string,
    accountId: string,
    focusId?: string,
    options?: { autoFocusDraft?: boolean },
  ) => void;
  onDeselect: () => void;
  advanceRef: React.MutableRefObject<(fromMessageId: string) => boolean>;
  onSelectionChange?: (rows: MessageSummary[]) => void;
};

const staleRepeat = (event: KeyboardEvent) =>
  event.repeat && performance.now() - event.timeStamp > 80;

export const listKey =
  (action: (event: KeyboardEvent) => void | boolean) => (event: KeyboardEvent) => {
    if (staleRepeat(event)) return;
    return action(event);
  };

export function useListNavigation(
  {
    accountId,
    alias,
    selectedAccountId,
    selectedMessageId: openMessageId,
    focusedMessageId: openFocusedMessageId,
    onSelectMessage,
    onDeselect,
    advanceRef,
    onSelectionChange,
  }: ListNavigationProps,
  messages: MessageSummary[],
  scope: string,
  triage: Triage,
) {
  const groupByDay = useInterfaceToggle(GROUP_MESSAGES_BY_DAY);
  const openMessagesWithArrows = useInterfaceToggle(OPEN_MESSAGES_WITH_ARROWS);
  const scrollRef = useRef<HTMLDivElement>(null);
  const keyboardNavRef = useRef(false);
  const [cursor, setCursor] = useState<{ key: string; focusId?: string } | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [collapsedDays, setCollapsedDays] = useState<ReadonlySet<number>>(new Set());
  const [selection, setSelection] = useState(() => emptySelection());
  const [previousScope, setPreviousScope] = useState(scope);
  if (scope !== previousScope) {
    setPreviousScope(scope);
    setCursor(null);
    setExpanded(new Set());
    setCollapsedDays(new Set());
    setSelection(emptySelection());
  }
  const keyOf = (row: MessageSummary) => rowKey(row, accountId);
  const openKey = openMessageId
    ? rowKey({ id: openMessageId }, selectedAccountId ?? accountId)
    : null;
  const selectedKey = openKey ?? cursor?.key ?? null;
  const focusedMessageId = openMessageId ? openFocusedMessageId : (cursor?.focusId ?? null);
  const selectedRow = messages.find((row) => keyOf(row) === selectedKey) ?? null;

  const { visible, entries } = useMemo(
    () => listEntries(messages, accountId, groupByDay, collapsedDays),
    [messages, accountId, groupByDay, collapsedDays],
  );
  const checkedRows = useMemo(
    () => visible.filter((row) => selection.checked.has(rowKey(row, accountId))),
    [visible, selection.checked, accountId],
  );
  const checkedCount = checkedRows.length;
  const checked = (row: MessageSummary) => selection.checked.has(keyOf(row));
  const clearChecked = () => setSelection(emptySelection());
  const selectAll = () => setSelection({ ...selection, checked: new Set(visible.map(keyOf)) });
  const toggleChecked = (row: MessageSummary) =>
    setSelection((prev) => toggleRow(prev, keyOf(row)));

  const toggleDay = (group: MessageDay) => {
    const next = new Set(collapsedDays);
    if (!next.delete(group.day)) {
      next.add(group.day);
      const hidden = new Set(group.messages.map(keyOf));
      setSelection((prev) => withoutRows(prev, hidden));
      if (cursor && hidden.has(cursor.key)) setCursor(null);
    }
    setCollapsedDays(next);
  };

  const selectForNavigation = (row: MessageSummary, focusId?: string) => {
    keyboardNavRef.current = !focusId;
    setCursor({ key: keyOf(row), focusId });
    if (openMessageId || openMessagesWithArrows) {
      onSelectMessage(row.id, row.accountId ?? accountId, focusId, { autoFocusDraft: false });
    }
  };

  const isExpanded = (row: MessageSummary) => expanded.has(threadKey(row, accountId));
  const expandedRows = visible.filter((row) => (row.threadCount ?? 1) > 1 && isExpanded(row));
  const threadsByKey = useThreads(
    expandedRows.map((m) => ({
      accountId: m.accountId ?? accountId,
      threadId: m.threadId || m.id,
    })),
    alias,
  );

  const threadMessagesOf = (row: MessageSummary): MessageSummary[] =>
    isExpanded(row) ? (threadsByKey.get(threadKey(row, accountId)) ?? []).toReversed() : [];
  const focusedMessage =
    (selectedRow && threadMessagesOf(selectedRow).find((m) => m.id === focusedMessageId)) ?? null;
  const toggleExpanded = (row: MessageSummary) => {
    const key = threadKey(row, accountId);
    const next = new Set(expanded);
    const closing = next.delete(key);
    if (!closing) next.add(key);
    setExpanded(next);
    if (closing && keyOf(row) === selectedKey && focusedMessageId) {
      setCursor({ key: keyOf(row) });
      if (openMessageId)
        onSelectMessage(row.id, row.accountId ?? accountId, undefined, { autoFocusDraft: false });
    }
  };

  const openMessage = (row: MessageSummary, focus?: MessageSummary) => {
    const owner = row.accountId ?? accountId;
    if (focus ? focus.unread : (row.threadUnread ?? row.unread)) {
      triage.change(
        focus ? { accountId: owner, messageId: focus.id } : rowTarget(row, accountId),
        "read",
      );
    }
    setCursor({ key: keyOf(row), focusId: focus?.id });
    onSelectMessage(row.id, owner, focus?.id);
  };

  const rowClick = (event: React.MouseEvent, row: MessageSummary) => {
    if (isModClick(event) && !event.altKey && !event.shiftKey) {
      onSelectMessage(row.id, row.accountId ?? accountId);
      return;
    }
    const key = keyOf(row);
    if (event.shiftKey) {
      setSelection((prev) => selectRange(prev, visible.map(keyOf), selectedKey, key));
    } else if (event.altKey || checkedCount) {
      const include =
        event.altKey && selectedRow && visible.includes(selectedRow) ? selectedKey : null;
      setSelection((prev) => toggleRow(prev, key, include ?? undefined));
    } else {
      setSelection(emptySelection(key));
      openMessage(row);
    }
  };

  const advance = (row: MessageSummary, focus?: MessageSummary | null) => {
    if (focus) {
      const siblings = threadMessagesOf(row);
      const next = pickAdvanceTarget(
        siblings,
        siblings.findIndex((m) => m.id === focus.id),
      );
      selectForNavigation(row, next?.id);
      return true;
    }
    const index = visible.indexOf(row);
    if (index < 0) return false;
    const next = pickAdvanceTarget(visible, index);
    if (!next) return false;
    selectForNavigation(next);
    return true;
  };

  const advanceFrom = (row: MessageSummary, focus?: MessageSummary | null) => {
    if (!advance(row, focus)) onDeselect();
  };
  const handlers = useHandlers({
    advanceReader(fromId: string) {
      return !!selectedRow && selectedRow.id === fromId && advance(selectedRow, focusedMessage);
    },
    escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || !checkedCount || isTypingTarget(event)) return;
      event.preventDefault();
      event.stopPropagation();
      clearChecked();
    },
  });
  useLayoutEffect(() => {
    advanceRef.current = handlers.advanceReader;
    return () => {
      advanceRef.current = () => false;
    };
  }, [advanceRef, handlers]);
  useEffect(() => {
    window.addEventListener("keydown", handlers.escape, true);
    return () => window.removeEventListener("keydown", handlers.escape, true);
  }, [handlers]);

  const selectionRef = useLatest(onSelectionChange);

  useEffect(() => {
    selectionRef.current?.(checkedRows.map((row) => (row.accountId ? row : { ...row, accountId })));
  }, [checkedRows, accountId, selectionRef]);
  useEffect(() => () => selectionRef.current?.([]), [selectionRef]);

  const move = (event: KeyboardEvent, step: 1 | -1, extend = false) => {
    if (staleRepeat(event)) return;
    if (!visible.length) return false;
    if (extend) {
      if (scrollRef.current?.closest("[inert]")) return false;
      const next = extendRange(selection, visible.map(keyOf), selectedKey, step);
      if (next) {
        if (next !== selection) {
          keyboardNavRef.current = true;
          setSelection(next);
        }
        return;
      }
    }
    const extent = selection.extent && visible.find((row) => keyOf(row) === selection.extent);
    const target = adjacentMessage(
      visible,
      extent || selectedRow,
      extent ? null : focusedMessage,
      step,
      threadMessagesOf,
    );
    if (checkedCount) clearChecked();
    if (target) selectForNavigation(target.row, target.focus?.id);
  };

  useCommandHandlers({
    "list.next": (event) => move(event, 1),
    "list.previous": (event) => move(event, -1),
    "list.extendSelectionDown": (event) => move(event, 1, true),
    "list.extendSelectionUp": (event) => move(event, -1, true),
    "list.open": listKey((event) => {
      if (
        event.key === "Enter" &&
        event.target instanceof HTMLButtonElement &&
        !event.target.matches("[data-message-row], .message-list-thread-row")
      )
        return false;
      if (!selectedRow) return false;
      openMessage(selectedRow, focusedMessage ?? undefined);
    }),
    "list.expandThread": listKey(() => {
      if (!selectedRow || (selectedRow.threadCount ?? 1) <= 1) return false;
      if (!isExpanded(selectedRow)) toggleExpanded(selectedRow);
    }),
    "list.collapseThread": listKey(() => {
      if (!selectedRow || !isExpanded(selectedRow)) return false;
      toggleExpanded(selectedRow);
    }),
  });
  const focusFirstVisible = () => {
    const first = visible[0];
    if (first) selectForNavigation(first);
  };

  return {
    scope,
    entries,
    visible,
    groupByDay,
    selectedRow,
    selectedKey,
    focusedMessage,
    focusedMessageId,
    scrollTarget: selection.extent ?? selectedKey,
    expanded,
    isExpanded,
    toggleExpanded,
    threadMessagesOf,
    toggleDay,
    scrollRef,
    keyboardNavRef,
    checkedRows,
    checkedCount,
    checked,
    selectAll,
    toggleChecked,
    clearChecked,
    advanceFrom,
    rowClick,
    openMessage,
    focusFirstVisible,
    advanceIfOpen: (row: MessageSummary) => {
      if (keyOf(row) === openKey) advanceFrom(row);
    },
    openThreadMessage: (row: MessageSummary, focus: MessageSummary) => {
      clearChecked();
      openMessage(row, focus);
    },
  };
}

export type ListNavigation = ReturnType<typeof useListNavigation>;
