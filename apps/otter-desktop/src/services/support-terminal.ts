import * as S from "effect/Schema";
import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SupportTerminals } from "@otter/shared/support";

import type { HostOS } from "../os/types.ts";

type Terminals = HostOS["terminals"];

const preferenceFile = (home: string) => path.join(home, "support-terminal.json");

const terminalId = S.String.check(S.isPattern(/^[\w.-]+$/));
const readTerminal = S.decodeUnknownEffect(S.fromJsonString(terminalId));
const selectedTerminal = (home: string) =>
  attempt(() => fs.readFile(preferenceFile(home), "utf8")).pipe(
    Effect.flatMap(readTerminal),
    Effect.orElseSucceed(() => null),
  );

export const getSupportTerminals = Effect.fnUntraced(function* (
  home: string,
  terminals: Terminals,
): Effect.fn.Return<SupportTerminals, Error> {
  const result = yield* attempt(() => terminals.list());
  const apps = [...new Map(result.apps.map((item) => [item.id, item])).values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const selected = yield* selectedTerminal(home);
  return {
    apps,
    defaultName: result.defaultName,
    selectedId: apps.some((item) => item.id === selected) ? selected : null,
  };
});

export const setSupportTerminal = Effect.fnUntraced(function* (
  home: string,
  terminals: Terminals,
  id: unknown,
): Effect.fn.Return<SupportTerminals, Error> {
  const available = yield* getSupportTerminals(home, terminals);
  if (id !== null && !available.apps.some((item) => item.id === id))
    return yield* Effect.fail(new Error("Choose an installed terminal."));
  yield* attempt(() => fs.writeFile(preferenceFile(home), JSON.stringify(id), { mode: 0o600 }));
  return { ...available, selectedId: id as string | null };
});

export const openSupportTerminal = Effect.fnUntraced(function* (
  home: string,
  terminals: Terminals,
  launcher: string,
): Effect.fn.Return<void, Error> {
  const saved = yield* selectedTerminal(home);
  const selected = saved ? (yield* getSupportTerminals(home, terminals)).selectedId : null;
  yield* attempt(() => terminals.open(launcher, selected));
});
