import { attempt } from "@otter/shared/effects";
import { DurableObject } from "cloudflare:workers";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { Env } from "./env.ts";
import { checkMailbox, scheduleEarlier } from "./mailbox-job.ts";

export class NotificationMailbox extends DurableObject<Env> {
  private running?: Fiber.Fiber<void, Error>;

  start(userId: string, email: string) {
    return Effect.runPromise(
      this.reset({ userId, email }).pipe(Effect.andThen(() => this.check(false))),
    );
  }
  changed() {
    const storage = this.ctx.storage;
    return Effect.runPromise(
      Effect.gen(function* () {
        if (yield* attempt(() => storage.get<number>("failures"))) return;
        yield* scheduleEarlier(storage, 2000);
      }),
    );
  }
  stop() {
    return Effect.runPromise(this.reset());
  }
  override alarm() {
    return Effect.runPromise(this.check(true));
  }
  // A new grant starts at the current cursor. Never announce arrivals from a disconnected grant.
  private reset(identity?: { userId: string; email: string }) {
    return attempt(() =>
      this.ctx.blockConcurrencyWhile(async () => {
        this.running?.interruptUnsafe();
        this.running = undefined;
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        if (identity) await this.ctx.storage.put("identity", identity);
      }),
    );
  }

  private check(background: boolean) {
    if (!this.running) {
      const fiber = Effect.runFork(checkMailbox(this.env, this.ctx.storage, background));
      this.running = fiber;
      fiber.addObserver(() => {
        if (this.running === fiber) this.running = undefined;
      });
    }
    return Fiber.join(this.running).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.failCause(cause),
      ),
    );
  }
}
