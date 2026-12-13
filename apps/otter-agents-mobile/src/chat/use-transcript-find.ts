import { findTurns } from "@otter/client/agents/chat-find";
import {
  showFoundMessage,
  useChats,
  type Conversation,
  type ChatsState,
} from "@otter/client/agents/chat-store";
import { callTurns } from "@otter/client/agents/transcript";
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";

import { adjacentMatch, selectedMatch } from "./transcript-position.ts";

export function useTranscriptFind(chat: Conversation) {
  const turns = useMemo(() => callTurns(chat.turns), [chat.turns]);
  const [arrival, setArrival] = useState<ChatsState["found"]>(null);
  // Search in Chats hands its result to the next focused transcript once. In-chat search stays local.
  useFocusEffect(
    useCallback(() => {
      const found = useChats.getState().found;
      if (!found) return;
      setArrival(found);
      showFoundMessage(null);
    }, []),
  );
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const matches = useMemo(() => (query.trim() ? findTurns(turns, query) : []), [turns, query]);
  const match = selectedMatch(matches, selected);
  const target = finding ? match.turnId : arrival?.turnId;
  const index = target ? turns.findIndex((turn) => turn.id === target) : -1;
  const foundId = index >= 0 ? target : undefined;
  const marks = finding ? query.trim() : foundId ? (arrival?.query ?? "") : "";
  const begin = useCallback(() => {
    setArrival(null);
    setFinding(true);
  }, []);
  const end = useCallback(() => {
    setFinding(false);
    setSelected(null);
    setQuery("");
  }, []);
  const change = (text: string) => {
    setQuery(text);
    setSelected(null);
  };
  const go = (step: 1 | -1) => setSelected(adjacentMatch(matches, match.at, step));
  return {
    turns,
    finding,
    begin,
    end,
    marks,
    index,
    foundId,
    animated: selected !== null,
    bar: { query, onChange: change, at: match.at, found: matches.length, onGo: go, onDone: end },
  };
}

export type TranscriptFind = ReturnType<typeof useTranscriptFind>;
