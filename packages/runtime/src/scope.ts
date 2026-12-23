import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

export function captureContext(): Context.Context<never> {
  return Fiber.getCurrent()?.context ?? Context.empty();
}

export function bindCallback<Args extends unknown[], A>(callback: (...args: Args) => A) {
  const run = Effect.runSyncWith(captureContext());
  return (...args: Args) => run(Effect.sync(() => callback(...args)));
}

export class Resources {
  private readonly data = new WeakMap<object, object>();
  active = true;
  readonly services: Context.Context<never>;
  constructor(services: Context.Context<never> = Context.empty()) {
    this.services = services;
  }

  get<A extends object>(create: () => A): A {
    const known = this.data.get(create);
    if (known) return known as A;
    const value = create();
    this.data.set(create, value);
    return value;
  }
}

export const RuntimeResources = Context.Reference<{ current: Resources }>(
  "otter/RuntimeResources",
  {
    defaultValue: () => ({ current: new Resources() }),
  },
);

export function resources() {
  return Context.get(captureContext(), RuntimeResources).current;
}

export function backendState<A extends object>(create: () => A) {
  return Object.assign(
    Effect.map(RuntimeResources, ({ current }) => current.get(create)),
    {
      current: () => resources().get(create),
    },
  );
}

export function currentService<I, A>(key: Context.Key<I, A>, ctx = captureContext()) {
  return Context.getOrElse(ctx, key, () => {
    const { services, active } = Context.get(ctx, RuntimeResources).current;
    if (!active) throw new Error("Core is not running.");
    return Context.getOrElse(services, key, () => {
      throw new Error("Core is not running.");
    });
  });
}

export const service = <I, A>(key: Context.Key<I, A>) =>
  Effect.contextWith((ctx: Context.Context<never>) => Effect.succeed(currentService(key, ctx)));

export function captureBackend() {
  const owner = resources();
  return () => owner.active;
}

export const makeResources = Effect.acquireRelease(
  Effect.contextWith((services: Context.Context<never>) =>
    Effect.succeed({ current: new Resources(services) }),
  ),
  ({ current }) =>
    Effect.sync(() => {
      current.active = false;
    }),
);
