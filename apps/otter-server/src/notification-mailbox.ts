import { DurableObject } from "cloudflare:workers";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { Env } from "./env.ts";
import { checkMailbox, scheduleEarlier } from "./mailbox-job.ts";

export class NotificationMailbox extends DurableObject<Env> {
  private running?: Fiber.Fiber<void, Error>;

  async start(userId: string, email: string) {
    await this.reset({ userId, email });
    await this.check(false);
  }

  async changed() {
    if (await this.ctx.storage.get<number>("failures")) return;
    await scheduleEarlier(this.ctx.storage, 2000);
  }

  async stop() {
    await this.reset();
  }

  override async alarm() {
    await this.check(true);
  }

  // A new grant starts at the current cursor. Never announce arrivals from a disconnected grant.
  private reset(identity?: { userId: string; email: string }) {
    return this.ctx.blockConcurrencyWhile(async () => {
      this.running?.interruptUnsafe();
      this.running = undefined;
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      if (identity) await this.ctx.storage.put("identity", identity);
    });
  }

  private check(background: boolean) {
    if (!this.running) {
      const fiber = Effect.runFork(checkMailbox(this.env, this.ctx.storage, background));
      this.running = fiber;
      fiber.addObserver(() => {
        if (this.running === fiber) this.running = undefined;
      });
    }
    return Effect.runPromise(
      Fiber.join(this.running).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.failCause(cause),
        ),
      ),
    );
  }
}
