import { describe, expect, it, vi } from "vite-plus/test";

import * as Effect from "effect/Effect";
import { unlessAborted } from "./pool.ts";

describe("unlessAborted", () => {
  it("removes its abort listener once the promise resolves so a later abort does not fire onAbort", async () => {
    const controller = new AbortController();
    const onAbort = vi.fn();
    const removeSpy = vi.spyOn(controller.signal, "removeEventListener");
    const result = await Effect.runPromise(
      unlessAborted(
        Effect.promise(() => Promise.resolve("ok")),
        controller.signal,
      ).pipe(Effect.tapError(() => Effect.sync(onAbort))),
    );
    expect(result).toBe("ok");
    expect(removeSpy).toHaveBeenCalledWith("abort", expect.any(Function));

    controller.abort(new DOMException("The request was cancelled.", "AbortError"));
    expect(onAbort).not.toHaveBeenCalled();
  });
});
