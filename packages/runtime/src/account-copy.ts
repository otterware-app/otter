import { backendState } from "./scope.ts";

type Copy = { owner?: string; active: boolean };

const context = backendState<{ copy: Copy }>(() => ({ copy: { active: false } }));

// An expired login retains its copy for recovery. A new session invalidates
// outstanding requests even when the same person signs straight back in.
export function bindAccountEvents(owner?: string, active = !!owner) {
  context.current().copy = { owner, active };
}

export const accountDataId = () => context.current().copy.owner;
export const activeAccountDataId = () =>
  context.current().copy.active ? context.current().copy.owner : undefined;

export function captureAccount() {
  const { copy } = context.current();
  return () => copy === context.current().copy;
}

export { AccountChanged } from "@otter/contracts/failures";
