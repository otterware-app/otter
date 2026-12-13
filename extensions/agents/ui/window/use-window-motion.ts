import { useLayoutEffect, useRef, type RefObject } from "react";
import { BUTTON, drawNotch } from "../agent-corner";
import { useThemeDesign } from "@otter/otter-web/extension-kit/theme/apply-theme";

export function useWindowMotion(
  panelRef: RefObject<HTMLDivElement | null>,
  closing: boolean,
  animationMs: number,
) {
  // The notch round it follows its size, drawn here rather than rendered: opening and closing,
  // it grows from the agent's button and shrinks back into it on every frame.
  const notchRef = useRef<SVGSVGElement>(null);
  const design = useThemeDesign();
  const animating = useRef(false);
  /** How open it's drawn, 0 to 1: a reversal starts from there. */
  const progress = useRef(0);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const notch = notchRef.current;
    if (!panel || !notch) return;
    const draw = () => {
      // Only open and still: while it opens or closes, the animation draws it.
      if (!animating.current && progress.current === 1)
        drawNotch(notch, panel.offsetWidth, panel.offsetHeight, design ?? null);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [design, panelRef]);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const notch = notchRef.current;
    if (!panel || !notch) return;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;
    const target = closing ? 0 : 1;
    if (closing && progress.current === 0) return;
    if (animationMs <= 0 || progress.current === target) {
      progress.current = target;
      panel.style.clipPath = "";
      panel.style.opacity = "";
      drawNotch(notch, width, height, design ?? null);
      return;
    }
    const from = progress.current;
    // From the first frame painted: mounting the chat can take a few frames itself.
    let start = -1;
    let raf = 0;
    animating.current = true;
    const frame = (now: number) => {
      if (start < 0) start = now;
      const t = Math.min(1, (now - start) / animationMs);
      const eased = 1 - (1 - t) ** 3;
      const k = from + (target - from) * eased;
      progress.current = k;
      const w = BUTTON + (width - BUTTON) * k;
      const h = BUTTON + (height - BUTTON) * k;
      panel.style.clipPath = `inset(${height - h}px 0 0 ${width - w}px round ${8 + 4 * k}px)`;
      panel.style.opacity = String(Math.min(1, k * 2));
      drawNotch(notch, w, h, design ?? null);
      if (t < 1) {
        raf = requestAnimationFrame(frame);
        return;
      }
      animating.current = false;
      if (!closing) {
        panel.style.clipPath = "";
        panel.style.opacity = "";
      }
    };
    frame(performance.now());
    start = -1;
    return () => {
      cancelAnimationFrame(raf);
      animating.current = false;
    };
  }, [animationMs, closing, design, panelRef]);

  return notchRef;
}
