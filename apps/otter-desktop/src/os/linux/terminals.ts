import * as Effect from "effect/Effect";
import { attempt } from "@otter/shared/effects";
/**
 * Linux's terminal apps (HostOS.terminals): the installed apps in the
 * TerminalEmulator category, and Debian's x-terminal-emulator as the default.
 * Terminals differ in how they take a command to run; the launcher goes in as
 * its own argument, never through a shell.
 */

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import * as path from "node:path";

import type { HostOS } from "../types.ts";
import { desktopEntries, type DesktopEntry } from "./desktop-entries.ts";

const DEFAULT_TERMINAL = "/usr/bin/x-terminal-emulator";

const RUN_ARGS: Record<string, string[]> = {
  "gnome-terminal": ["--"],
  kgx: ["--"],
  ptyxis: ["--"],
  "xfce4-terminal": ["-x"],
  "mate-terminal": ["-x"],
  terminator: ["-x"],
  wezterm: ["start", "--"],
  kitty: [],
  foot: [],
};

const isTerminal = (entry: DesktopEntry) => entry.categories.includes("TerminalEmulator");

export function terminalCommand(exec: string[], launcher: string): string[] {
  const binary = path.basename(exec[0]!);
  return [...exec, ...(RUN_ARGS[binary] ?? ["-e"]), launcher];
}

function defaultTerminalBinary(): string | null {
  try {
    return path.basename(realpathSync(DEFAULT_TERMINAL));
  } catch {
    return null;
  }
}

function launch(command: string[]) {
  return Effect.callback<void, Error>((resume) => {
    const child = spawn(command[0]!, command.slice(1), { detached: true, stdio: "ignore" });
    child.once("error", (e) => resume(Effect.fail(e)));
    child.once("spawn", () => {
      child.unref();
      resume(Effect.void);
    });
  });
}

export const linuxTerminals: HostOS["terminals"] = {
  async list() {
    const terminals = (await desktopEntries()).filter(isTerminal);
    const binary = defaultTerminalBinary();
    const byDefault = terminals.find(
      (entry) => binary && binary.replace(/\.wrapper$/, "") === path.basename(entry.exec[0]!),
    );
    return {
      apps: terminals.map(({ id, name }) => ({ id, name })),
      defaultName: byDefault?.name ?? null,
    };
  },
  open: (launcher, terminalId) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const terminals = (yield* attempt(() => desktopEntries())).filter(isTerminal);
        const chosen = terminalId ? terminals.find((entry) => entry.id === terminalId) : undefined;
        if (chosen) return yield* launch(terminalCommand(chosen.exec, launcher));
        // Debian requires x-terminal-emulator to take `-e command args…`.
        if (defaultTerminalBinary()) return yield* launch([DEFAULT_TERMINAL, "-e", launcher]);
        if (terminals[0]) return yield* launch(terminalCommand(terminals[0].exec, launcher));
        return yield* Effect.fail(new Error("No terminal is installed."));
      }),
    ),
  // bash is on every Debian system; zsh may not be.
  launcher: { fileName: "investigate-otter.sh", shebang: "#!/bin/bash -l" },
};
