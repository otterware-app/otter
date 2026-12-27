import type { NativeImage, WebContents } from "electron";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Schedule from "effect/Schedule";
import { attempt } from "@otter/shared/effects";

import { active, evaluateInPage, type AgentTab } from "./session.ts";

const UNDRAWN =
  "Couldn't take a picture of this tab: its page isn't being drawn, or isn't responding. " +
  "Try again, or read it with browser_snapshot.";

const readSize = S.decodeUnknownEffect(S.Tuple([S.Finite, S.Finite]));

const holds = new WeakMap<WebContents, number>();

/** A hidden window draws nothing, its pages included, unless its throttling is off. */
function keepDrawing(window: WebContents, change: 1 | -1) {
  if (window.isDestroyed()) return;
  const held = (holds.get(window) ?? 0) + change;
  holds.set(window, held);
  window.setBackgroundThrottling(held === 0);
}

const drawn = <A, E>(contents: WebContents, work: Effect.Effect<A, E>) =>
  Effect.suspend(() => {
    const window = contents.hostWebContents;
    if (window?.mainFrame.visibilityState !== "hidden") return work;
    return Effect.acquireUseRelease(
      Effect.sync(() => keepDrawing(window, 1)),
      () => work,
      () => Effect.sync(() => keepDrawing(window, -1)),
    );
  });

const PAINTED =
  "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))";

/** A page on its way back from off-screen refuses at first, answers with part of itself, or never does. */
const attemptCapture = Effect.fnUntraced(function* (page: AgentTab, width: number, height: number) {
  yield* active(page);
  const image: NativeImage = yield* attempt(() => page.contents.capturePage()).pipe(
    Effect.timeout("1 second"),
  );
  yield* active(page);
  const size = image.getSize();
  const whole = Math.abs((size.width * height) / width - size.height) <= 0.02 * size.height + 2;
  if (image.isEmpty() || !whole) return yield* Effect.fail(new Error(UNDRAWN));
  return image.resize({ width });
});

/** Adapted from T3 Code's apps/desktop/src/preview/Manager.ts (captureStillImage), MIT. */
export const capture = Effect.fnUntraced(function* (page: AgentTab) {
  const [width, height] = yield* evaluateInPage(page, "[innerWidth, innerHeight]").pipe(
    Effect.flatMap(readSize),
  );
  yield* active(page);
  return yield* drawn(
    page.contents,
    Effect.gen(function* () {
      yield* evaluateInPage(page, PAINTED).pipe(Effect.timeout("1 second"), Effect.ignore);
      return yield* attemptCapture(page, width, height).pipe(
        Effect.retry({
          schedule: Schedule.spaced("120 millis"),
          while: () => active(page).pipe(Effect.as(true)),
        }),
        Effect.timeoutOrElse({
          duration: "5 seconds",
          orElse: () => Effect.fail(new Error(UNDRAWN)),
        }),
      );
    }),
  );
});
