import { EXTENSIONS } from "./builtins";

export { EXTENSIONS };

/** A kind of agent's mark, by its extension's id. */
export const agentMark = (kind: string | undefined) =>
  EXTENSIONS.find((e) => e.manifest.id === kind)?.agent?.Mark;

/** What a kind of agent says of itself (its extension's `shared/traits.ts`). */
export const agentTraits = (kind: string | undefined) =>
  EXTENSIONS.find((e) => e.manifest.id === kind)?.agent?.traits;
