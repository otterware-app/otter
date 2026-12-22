import * as D1 from "@effect/sql-d1/D1Client";
import { attempt } from "@otter/shared/effects";
import { DurableObject } from "cloudflare:workers";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { databaseCause } from "./database.ts";
import type { Env } from "./env.ts";
import { checkMailbox, scheduleEarlier } from "./mailbox-job.ts";

export class NotificationMailbox extends DurableObject<Env> {
  private running?: { stop: Deferred.Deferred<void>; done: Deferred.Deferred<void, Error> };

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
        if (this.running) Deferred.doneUnsafe(this.running.stop, Effect.void);
        this.running = undefined;
        await this.ctx.storage.deleteAlarm();
        await this.ctx.storage.deleteAll();
        if (identity) await this.ctx.storage.put("identity", identity);
      }),
    );
  }

  private check(background: boolean) {
    return Effect.suspend(() => {
      if (this.running) return Deferred.await(this.running.done);
      const job = { stop: Deferred.makeUnsafe<void>(), done: Deferred.makeUnsafe<void, Error>() };
      this.running = job;
      return checkMailbox(this.env, this.ctx.storage, background).pipe(
        Effect.provide(D1.layer({ db: this.env.DB })),
        Effect.mapError(databaseCause),
        Effect.raceFirst(Deferred.await(job.stop)),
        Effect.onExit((exit) => {
          if (this.running === job) this.running = undefined;
          return Deferred.done(job.done, exit);
        }),
      );
    });
  }
}
