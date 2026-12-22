const TYPING = "input, textarea, select, [contenteditable=''], [contenteditable='true']";

export function isEditable(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || !!target.closest(TYPING));
}

/**
 * A dialog or popover is open. Toasts don't count: Base UI gives each one
 * role="dialog", but they're passing notices ("Archived · Undo") and must not
 * swallow mail shortcuts while they're on screen. Nor does a card that sits in its
 * page (`data-inline-card`), as Calendar's event does.
 */
export function isOverlayOpen(): boolean {
  return Array.from(
    document.querySelectorAll(
      ':is([role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="select-content"]):not([data-closed], [hidden], [data-inline-card])',
    ),
  ).some((el) => !el.closest('[data-slot="toast-viewport"]'));
}

export const isTypingTarget = (event: KeyboardEvent) => isEditable(event.target) || isOverlayOpen();

const PANES = "[data-keyboard-pane], [data-composer], [data-compose-window]";
let lastTouched: Element | null = null;

function follow({ target }: Event) {
  // A menu or dialog leaves the keyboard with the pane it was opened from.
  if (!(target instanceof Element) || target.closest("[data-base-ui-portal]")) return;
  lastTouched = target.closest(PANES);
}

/** Follows the pane last clicked or focused: a click on plain text moves no focus. */
export function followPanes(): () => void {
  window.addEventListener("pointerdown", follow, true);
  window.addEventListener("focusin", follow, true);
  return () => {
    window.removeEventListener("pointerdown", follow, true);
    window.removeEventListener("focusin", follow, true);
    lastTouched = null;
  };
}

/** Whether keys go to the main pane, not to a side panel or a composer over it. */
export function mainPaneHasKeyboard(): boolean {
  return (
    !lastTouched?.isConnected ||
    !!lastTouched.closest("[inert]") ||
    lastTouched.checkVisibility?.() === false
  );
}
