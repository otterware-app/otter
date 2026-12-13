import { backendCache } from "./cache.ts";

type Copy = { owner?: string; active: boolean };

const context = backendCache<{ copy: Copy }>(() => ({ copy: { active: false } }));

// An expired login retains its copy for recovery. A new session invalidates
// outstanding requests even when the same person signs straight back in.
export function bindAccountEvents(owner?: string, active = !!owner) {
  context().copy = { owner, active };
}

export const accountDataId = () => context().copy.owner;
export const activeAccountDataId = () => (context().copy.active ? context().copy.owner : undefined);

export function captureAccount() {
  const { copy } = context();
  return () => copy === context().copy;
}

export class AccountChanged extends Error {
  constructor() {
    super("The Otter account changed.");
  }
}
