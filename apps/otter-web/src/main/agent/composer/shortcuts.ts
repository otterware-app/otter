type ComposerState = {
  pickingSkill: boolean;
  canRemoveSkill: boolean;
  editing: boolean;
};

export function composerShortcut(
  event: Pick<KeyboardEvent, "key" | "isComposing" | "shiftKey" | "defaultPrevented">,
  state: ComposerState,
) {
  if (event.defaultPrevented || event.isComposing) return;
  if (state.pickingSkill) {
    switch (event.key) {
      case "ArrowDown":
        return "next-skill";
      case "ArrowUp":
        return "previous-skill";
      case "Enter":
      case "Tab":
        return "pick-skill";
      case "Escape":
        return "dismiss-skills";
    }
  }
  if (event.key === "Backspace" && state.canRemoveSkill) return "remove-skill";
  if (event.key === "Escape" && state.editing) return "cancel-edit";
  if (event.key === "Enter" && !event.shiftKey) return "send";
}
