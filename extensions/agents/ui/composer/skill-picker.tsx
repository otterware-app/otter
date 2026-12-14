import { useState, type RefObject } from "react";
import {
  skillCommand,
  slashQuery as slashQueryOf,
  slashSkills as slashSkillsOf,
  useSkills,
} from "../../client/composer.ts";
import { setDraft } from "../../client/chat-store.ts";
import { cn } from "@otter/ui/lib/utils";
import type { AgentId, Skill } from "../../client/api.ts";

export function useSkillPicker(
  chatId: string,
  draft: string,
  agentId: AgentId,
  usable: boolean,
  inputRef: RefObject<HTMLTextAreaElement | null>,
) {
  const skills = useSkills(agentId, usable).data ?? [];

  const [slashDismissed, setSlashDismissed] = useState(false);
  const [index, setSlashIndex] = useState(0);
  const [activeSkill, setActiveSkill] = useState<Skill | null>(null);
  const handleDraftChange = (value: string) => {
    setSlashDismissed(false);
    const command = activeSkill ? null : skillCommand(value, skills);
    if (command) {
      setActiveSkill(command.skill);
      setDraft(chatId, command.rest);
      return;
    }
    setDraft(chatId, value);
  };
  const slashQuery = slashQueryOf(draft);
  const slashSkills = slashSkillsOf(skills, slashQuery);
  const slashOpen = slashQuery !== null && !slashDismissed && slashSkills.length > 0;

  const slashIndex = Math.max(0, Math.min(index, slashSkills.length - 1));
  const [indexForQuery, setIndexForQuery] = useState(slashQuery);
  if (indexForQuery !== slashQuery) {
    setIndexForQuery(slashQuery);
    setSlashIndex(0);
  }
  const pickSkill = (skill: Skill) => {
    setActiveSkill(skill);
    setDraft(chatId, "");
    setSlashDismissed(true);
    inputRef.current?.focus();
  };

  const [shownChat, setShownChat] = useState(chatId);
  if (shownChat !== chatId) {
    setShownChat(chatId);
    setActiveSkill(null);
    setSlashDismissed(false);
    setSlashIndex(0);
  }

  return {
    activeSkill,
    handleDraftChange,
    clear: () => setActiveSkill(null),
    open: slashOpen,
    items: slashSkills,
    index: slashIndex,
    highlight: setSlashIndex,
    pick: pickSkill,
    dismiss: () => setSlashDismissed(true),
  };
}

export function SkillPicker({ picker }: { picker: ReturnType<typeof useSkillPicker> }) {
  const {
    items: slashSkills,
    index: slashIndex,
    highlight: setSlashIndex,
    pick: pickSkill,
  } = picker;
  return (
    <div className="dropdown-glass absolute inset-x-0 bottom-full z-20 mb-1 max-h-64 overflow-y-auto rounded-3xl p-(--menu-inset) shadow-overlay">
      <div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">Skills</div>
      {slashSkills.map((s, i) => (
        <button
          key={s.name}
          type="button"
          ref={i === slashIndex ? revealSkill : undefined}
          onMouseDown={(e) => {
            e.preventDefault();
            pickSkill(s);
          }}
          onMouseEnter={() => setSlashIndex(i)}
          className={cn(
            "flex w-full flex-col items-start rounded-xl px-2.5 py-1.5 text-left",
            i === slashIndex && "bg-primary/15 margin:bg-accent-surface",
          )}
        >
          <span className="text-sm font-medium text-foreground">/{s.name}</span>
          <span className="w-full truncate text-xs text-muted-foreground">{s.description}</span>
        </button>
      ))}
    </div>
  );
}

function revealSkill(item: HTMLButtonElement | null) {
  item?.scrollIntoView({ block: "nearest" });
}
