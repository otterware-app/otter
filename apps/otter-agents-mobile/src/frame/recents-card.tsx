import {
  isProviderUsable,
  useAgentProviders,
} from "@otter/extension-agents/client/agent-providers";
import {
  canCreateTasks,
  keyOf,
  useScheduledTasks,
} from "@otter/extension-agents/client/agent-scheduled";
import { chatsWaitingOnYou, draftPreview } from "@otter/extension-agents/client/chat-list";
import { hasDraft, isBlank, useChats } from "@otter/extension-agents/client/chat-store";
import { useUpdateAgents } from "@otter/extension-agents/client/agent-settings";
import { BadgeDot } from "@otter/ui-native/components/badge";
import { GlassCard, GlassCardRow } from "@otter/ui-native/components/glass-popover";
import { Icon, type IconName } from "@otter/ui-native/components/icon";
import { Spinner } from "@otter/ui-native/components/spinner";
import { haptics } from "@otter/ui-native/haptics";
import {
  SHARED,
  type DriveArtifact,
  type DriveFolder,
} from "@otter/extension-otter-drive/shared/api";
import { topOf } from "@otter/extension-otter-drive/shared/documents";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { View } from "react-native";

import { AgentAvatar } from "../agents/agent-avatar.tsx";
import type { Card } from "./frame-store.ts";
import { openChat, useAsk } from "./navigation.ts";
import { TABS } from "./tabs.ts";

type Status = "working" | "unread" | "failed" | "chosen" | null;

/** A row of a card: a chat, a task, a document or an agent. */
type Item = {
  id: string;
  title: string;
  agent?: string;
  icon?: IconName;
  status?: Status;
  open: () => void;
};

type Contents = { items: Item[]; new?: { title: string; icon: IconName; open: () => void } };

/** What a card lists (RootView.swift's `cardView`): the newest of a tab, your agents, or drafts. */
function useContents(card: Card): Contents {
  const chats = useChats((s) => s.conversations);
  const drafts = useChats((s) => s.drafts);
  const runs = useChats((s) => s.runs);
  const unseen = useChats((s) => s.unseen);
  const approvals = useChats((s) => s.approvals);
  const questions = useChats((s) => s.questions);
  const waiting = chatsWaitingOnYou({ runs, approvals, questions });
  const providers = useAgentProviders().data;
  const scheduled = useScheduledTasks().data;
  const updateAgents = useUpdateAgents();
  const ask = useAsk();
  const qc = useQueryClient();
  const usable = providers?.providers.filter(isProviderUsable) ?? [];
  const newest = <T extends { updatedAt: number }>(list: T[]) =>
    list.toSorted((a, b) => b.updatedAt - a.updatedAt).slice(0, 5);

  switch (card.kind === "recents" ? card.tab : card.kind) {
    case "agents":
      return {
        items: usable.map((p) => ({
          id: p.id,
          title: p.name,
          agent: p.id,
          status: p.id === providers?.selected ? "chosen" : null,
          open: () => {
            haptics.tap();
            updateAgents({ selected: p.id });
          },
        })),
        new: { title: "Your agents", icon: "gearshape", open: () => router.push("/settings") },
      };
    case "drafts":
      return {
        items: newest(chats.filter((c) => hasDraft(drafts, c.id))).map((c) => ({
          id: c.id,
          title: isBlank(c) ? draftPreview(drafts[c.id] ?? "") || "New chat" : c.title,
          agent: c.provider,
          open: () => openChat(c.id),
        })),
        new: { title: "New chat", icon: "plus.circle.fill", open: ask },
      };
    case "chats":
      return {
        items: newest(chats.filter((c) => !isBlank(c))).map((c) => ({
          id: c.id,
          title: c.title || "New chat",
          agent: c.provider,
          status: runs[c.id] ? "working" : unseen.has(c.id) || waiting.has(c.id) ? "unread" : null,
          open: () => openChat(c.id),
        })),
        new: { title: "New chat", icon: "plus.circle.fill", open: ask },
      };
    case "scheduled": {
      const tasks = (scheduled ?? [])
        .flatMap((agent) => agent.tasks)
        .sort((a, b) => (b.lastRun?.at ?? 0) - (a.lastRun?.at ?? 0))
        .slice(0, 5);
      return {
        items: tasks.map((task) => ({
          id: keyOf(task),
          title: task.name,
          agent: task.provider,
          status: task.running ? "working" : task.lastRun?.status === "error" ? "failed" : null,
          open: () => router.navigate({ pathname: "/scheduled/[id]", params: { id: keyOf(task) } }),
        })),
        new: canCreateTasks(scheduled ?? [])
          ? {
              title: "New task",
              icon: "plus.circle.fill",
              open: () => router.navigate("/scheduled/new"),
            }
          : undefined,
      };
    }
    case "drive":
      return { items: documentItems(qc) };
  }
}

function documentItems(qc: QueryClient): Item[] {
  return cachedDocumentsOfShownDrives(qc)
    .sort((x, y) => y.document.updatedAt.localeCompare(x.document.updatedAt))
    .slice(0, 5)
    .map(({ document: { id, title }, folder }) => ({
      id,
      title,
      icon: "doc.text",
      open: () =>
        router.navigate({
          pathname: "/drive/documents/[id]",
          params: { id, ...(folder ? { folder } : {}) },
        }),
    }));
}

function cachedDocumentsOfShownDrives(qc: QueryClient) {
  const status = qc.getQueryData<{ hidden: string[] }>(["otter-drive", "status"]);
  const hidden = new Set(status?.hidden);
  const folders = qc.getQueryData<DriveFolder[]>(["otter-drive", "folders"]) ?? [];
  const inHiddenDrive = (folder: DriveFolder) => hidden.has(topOf(folders, folder).id);
  const isListShown = (where: string) => {
    if (where === SHARED) return !hidden.has(SHARED);
    const folder = folders.find((f) => f.id === where);
    return folder !== undefined && !inHiddenDrive(folder);
  };
  const isShown = (document: DriveArtifact) => {
    const home = folders.find((f) => f.id === document.folderId);
    return !document.archived && !(home && inHiddenDrive(home));
  };

  const found = new Map<string, { document: DriveArtifact; folder?: string }>();
  const lists = qc.getQueriesData<DriveArtifact[]>({ queryKey: ["otter-drive", "artifacts"] });
  for (const [key, documents] of lists) {
    const where = String(key[2]);
    if (key[3] === true || !isListShown(where)) continue;
    const folder = where === SHARED ? undefined : where;
    for (const document of documents ?? [])
      if (!found.has(document.id) && isShown(document))
        found.set(document.id, { document, folder });
  }
  return [...found.values()];
}

function StatusMark({ status }: { status: Status | undefined }) {
  switch (status) {
    case "working":
      return <Spinner size="mini" />;
    case "unread":
      return <BadgeDot />;
    case "failed":
      return <Icon name="exclamationmark.circle.fill" size={12} color="error" />;
    case "chosen":
      return <Icon name="checkmark" size={12} weight="semibold" color="primary" />;
    default:
      return null;
  }
}

/**
 * What was in a tab lately, and a new one of it at the bottom; the same shared Liquid Glass card
 * lists your agents and your drafts.
 */
export function RecentsCard({ card, close }: { card: Card; close: () => void }) {
  const { items, new: fresh } = useContents(card);
  const pick = (open: () => void) => {
    close();
    open();
  };
  return (
    <GlassCard radius={22} style={{ width: 244, padding: 6 }}>
      {items.map((item) => (
        <GlassCardRow
          key={item.id}
          compact
          title={item.title}
          selected={item.status === "chosen"}
          leading={
            <View style={{ width: 18, alignItems: "center" }}>
              {item.icon ? (
                <Icon name={item.icon} size={14} color="mutedForeground" />
              ) : (
                <AgentAvatar agent={item.agent} size={16} />
              )}
            </View>
          }
          trailing={<StatusMark status={item.status} />}
          onPress={() => pick(item.open)}
        />
      ))}
      {fresh ? (
        <GlassCardRow
          compact
          title={fresh.title}
          leading={
            <View style={{ width: 18, alignItems: "center" }}>
              <Icon name={fresh.icon} size={15} />
            </View>
          }
          onPress={() => pick(fresh.open)}
        />
      ) : null}
    </GlassCard>
  );
}

/** Where a card stands over the bar: under the tab held, or at the ask bar's ends. */
export const cardAlignment = (card: Card): "left" | "center" | "right" =>
  card.kind === "agents" || (card.kind === "recents" && card.tab === TABS[0].id)
    ? "left"
    : card.kind === "recents" && card.tab === "scheduled"
      ? "center"
      : "right";
