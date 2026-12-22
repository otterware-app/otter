/**
 * Ported from T3 Code (github.com/pingdotgg/t3code at a1e7ac2b2; MIT, see THIRD_PARTY_NOTICES.md):
 * apps/web/src/components/Sidebar.motion.ts. Rows glide to where a change puts them, and fade in
 * and out as they join and leave the list.
 */
const motionTiming = { duration: 150, easing: "ease-out" };
const rowTravel = (height: number) => Math.min(height, 40);
// Fades clone removed rows and animate clones and entries; intervening layout reads force reflows.
const MAX_FADED_ROWS_PER_UPDATE = 40;

type RowPosition = { top: number; left: number; width: number; height: number };

function progress(animation: Animation) {
  return animation.playState === "finished"
    ? 1
    : (animation.effect?.getComputedTiming().progress ?? 0);
}

type Positions = ReadonlyMap<HTMLElement, RowPosition>;

const rowPosition = (node: HTMLElement): RowPosition => ({
  top: node.offsetTop,
  left: node.offsetLeft,
  width: node.offsetWidth,
  height: node.offsetHeight,
});

function rowsMissingFrom(other: Positions, rows: Positions) {
  return [...rows].filter(([node]) => !other.has(node));
}

function countFades(before: Positions, after: Positions): number {
  const changed = [...rowsMissingFrom(after, before), ...rowsMissingFrom(before, after)];
  return changed.filter(([, position]) => position.height > 0).length;
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

function removeIdentity(root: HTMLElement) {
  for (const element of [root, ...root.querySelectorAll("*")]) {
    if (element.namespaceURI !== SVG_NAMESPACE) element.removeAttribute("id");
    element.removeAttribute("data-chat-item");
    element.removeAttribute("data-testid");
  }
}

function ghostOf(node: HTMLElement, position: RowPosition, top: number): HTMLElement {
  const ghost = node.cloneNode(true) as HTMLElement;
  removeIdentity(ghost);
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  Object.assign(ghost.style, {
    position: "absolute",
    top: `${top}px`,
    left: `${position.left}px`,
    width: `${position.width}px`,
    height: `${position.height}px`,
    margin: "0",
    boxSizing: "border-box",
    contentVisibility: "visible",
    transform: "none",
    transition: "none",
    pointerEvents: "none",
  });
  return ghost;
}

const onFinish = (animation: Animation, finished: () => void) =>
  animation.addEventListener("finish", finished, { once: true });

export function createSidebarListMotion(positionedList: HTMLUListElement) {
  let positions: Positions | null = null;
  let disposed = false;
  const reducedMotion = positionedList.ownerDocument.defaultView?.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );
  const running = new Map<HTMLElement, { animation: Animation; offset: number }>();
  const entering = new Map<HTMLElement, { animation: Animation; travel: number }>();
  const exiting = new Map<HTMLElement, Animation>();
  let released: Map<HTMLElement, number> | null = null;

  const liveRows = () =>
    Array.from(positionedList.children).filter(
      (node): node is HTMLElement => node instanceof HTMLElement && !exiting.has(node),
    );

  const remainingOffset = (node: HTMLElement) => {
    const current = running.get(node);
    const run = current ? current.offset * (1 - progress(current.animation)) : 0;
    const entry = entering.get(node);
    const enter = entry ? entry.travel * (1 - progress(entry.animation)) : 0;
    return run + enter;
  };
  const clearFades = () => {
    for (const entry of entering.values()) entry.animation.cancel();
    for (const animation of exiting.values()) animation.cancel();
    for (const node of exiting.keys()) node.remove();
    entering.clear();
    exiting.clear();
  };
  const fadeOut = (node: HTMLElement, position: RowPosition, travel: number) => {
    if (position.height === 0) return;
    const ghost = ghostOf(node, position, position.top + remainingOffset(node));
    positionedList.append(ghost);
    const entry = entering.get(node);
    const opacity = entry ? progress(entry.animation) : 1;
    const animation = ghost.animate(
      [
        { opacity, transform: "translateY(0px)" },
        { opacity: 0, transform: `translateY(${travel}px)` },
      ],
      motionTiming,
    );
    exiting.set(ghost, animation);
    onFinish(animation, () => {
      ghost.remove();
      exiting.delete(ghost);
    });
  };
  const fadeIn = (node: HTMLElement, travel: number) => {
    const animation = node.animate(
      [
        { opacity: 0, transform: `translateY(${travel}px)` },
        { opacity: 1, transform: "translateY(0px)" },
      ],
      motionTiming,
    );
    entering.set(node, { animation, travel });
    onFinish(animation, () => {
      if (entering.get(node)?.animation === animation) entering.delete(node);
    });
  };

  const cancel = (node: HTMLElement) => {
    running.get(node)?.animation.cancel();
    running.delete(node);
  };
  const suspend = () => {
    for (const node of running.keys()) cancel(node);
    clearFades();
    positions = null;
    released = null;
  };
  const move = (node: HTMLElement, offset: number) => {
    cancel(node);
    const entry = entering.get(node);
    if (entry) entry.travel = 0;
    if (offset === 0 && !entry) return;
    const animation = node.animate(
      [{ transform: `translateY(${offset}px)` }, { transform: "translateY(0px)" }],
      motionTiming,
    );
    running.set(node, { animation, offset });
    onFinish(animation, () => {
      if (running.get(node)?.animation === animation) running.delete(node);
    });
  };

  const shiftsBetween = (before: Positions, after: Positions) => {
    const shifts = new Map<HTMLElement, number>();
    for (const [node, position] of after) {
      const previousTop = before.get(node)?.top;
      if (previousTop === undefined || previousTop === position.top) continue;
      shifts.set(node, previousTop + remainingOffset(node) - position.top);
    }
    return shifts;
  };

  const shiftOfRowAbove = (
    node: HTMLElement,
    order: readonly HTMLElement[],
    shifts: ReadonlyMap<HTMLElement, number>,
    stays: Positions,
  ) => {
    for (let above = order.indexOf(node) - 1; above >= 0; above--) {
      const row = order[above]!;
      const shift = shifts.get(row);
      if (shift !== undefined) return shift;
      if (stays.has(row)) return remainingOffset(row);
    }
    return undefined;
  };

  const fadeOutRemovedRows = (
    before: Positions,
    after: Positions,
    shifts: ReadonlyMap<HTMLElement, number>,
  ) => {
    const order = [...before.keys()];
    for (const [node, position] of rowsMissingFrom(after, before)) {
      const shift = shiftOfRowAbove(node, order, shifts, after);
      fadeOut(node, position, shift === undefined ? rowTravel(position.height) : -shift);
    }
  };

  const glideAndFadeInRows = (
    before: Positions,
    after: Positions,
    shifts: ReadonlyMap<HTMLElement, number>,
  ) => {
    const order = [...after.keys()];
    for (const [node, position] of after) {
      const shift = shifts.get(node);
      if (shift !== undefined) move(node, shift);
      if (before.has(node) || position.height <= 0) continue;
      const shiftAbove = shiftOfRowAbove(node, order, shifts, before);
      fadeIn(node, shiftAbove ?? -rowTravel(position.height));
    }
  };

  const cancelEntriesOfRowsGone = (after: Positions) => {
    for (const [node, entry] of entering) {
      if (after.has(node)) continue;
      entry.animation.cancel();
      entering.delete(node);
    }
  };

  const animateChange = (before: Positions, after: Positions) => {
    const shifts = shiftsBetween(before, after);
    fadeOutRemovedRows(before, after, shifts);
    cancelEntriesOfRowsGone(after);
    for (const node of running.keys()) if (!after.has(node)) cancel(node);
    glideAndFadeInRows(before, after, shifts);
  };

  const stopAnimating = () => {
    clearFades();
    for (const node of running.keys()) cancel(node);
  };

  const glideReleasedRows = (after: Positions) => {
    if (released !== null && !reducedMotion?.matches) {
      for (const [node, position] of after) {
        const top = released.get(node);
        if (top !== undefined) move(node, top - position.top);
      }
    }
    released = null;
  };

  const isHidden = () => positionedList.getClientRects().length === 0;

  return {
    update(animate: boolean) {
      if (disposed) return;
      if (isHidden()) return suspend();
      const before = positions;
      const after = new Map(liveRows().map((node) => [node, rowPosition(node)]));
      const canAnimate = animate && before !== null && !reducedMotion?.matches;
      if (canAnimate && countFades(before, after) <= MAX_FADED_ROWS_PER_UPDATE)
        animateChange(before, after);
      else stopAnimating();
      glideReleasedRows(after);
      positions = after;
    },
    release() {
      suspend();
      const origin = positionedList.getBoundingClientRect().top;
      released = new Map(
        liveRows().map((node) => [node, node.getBoundingClientRect().top - origin]),
      );
    },
    suspend,
    dispose() {
      suspend();
      disposed = true;
    },
  };
}
