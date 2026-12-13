import { attempt } from "../../runtime/effects.ts";
import * as sessions from "../sessions.ts";
import {
  command,
  everyItem,
  isObject,
  providerOf,
  required,
  sessionIdOf,
  text,
  type AgentHandlers,
} from "./input.ts";

function target(p: { targetId: string; profile?: string }) {
  return {
    targetId: required(p?.targetId, "A tab is required."),
    profile: text(p?.profile) || undefined,
  };
}

function size(value: number) {
  return Math.round(Math.min(Math.max(Number.isFinite(value) && value ? value : 1280, 320), 2000));
}

function sequence(value: number | undefined) {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
    throw new Error("Invalid browser sequence.");
  return value;
}

export const browserOperations = {
  browserView: (p) =>
    attempt(() =>
      sessions.browserView(providerOf(p), sessionIdOf(p), {
        width: size(p.width),
        height: size(p.height),
        except: text(p.except) || undefined,
      }),
    ),
  browserInput: (p) =>
    command(() => {
      const provider = providerOf(p);
      const { take, events } = p;
      if (take !== undefined && typeof take !== "boolean")
        throw new Error("Invalid browser control request.");
      if (events !== undefined && !everyItem(events, isObject))
        throw new Error("Invalid browser input.");
      return sessions.browserInput(provider, { ...target(p), take, seq: sequence(p.seq), events });
    }),
  browserEvents: (p) =>
    attempt(() => {
      const provider = providerOf(p);
      return sessions.browserEvents(provider, {
        ...target(p),
        since: sequence(p.since),
        run: text(p.run) || undefined,
        waitMs: Number.isFinite(p.waitMs) ? Math.min(Math.max(p.waitMs, 0), 25_000) : 0,
      });
    }),
  browserUpload: (p) =>
    command(() => {
      const provider = providerOf(p);
      // An empty list cancels the file chooser. A bad file must never turn into cancellation.
      if (!Array.isArray(p.files)) throw new Error("A file list is required.");
      const files = Array.from(p.files, (file) => {
        if (!text(file?.name) || typeof file.data !== "string")
          throw new Error("Invalid file upload.");
        return { name: file.name, data: file.data };
      });
      return sessions.browserUpload(provider, { ...target(p), files });
    }),
} satisfies AgentHandlers;
