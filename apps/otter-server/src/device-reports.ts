import * as Option from "effect/Option";
import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import type { PresenceDevice } from "@otter/contracts/relay";

export type DeviceReport =
  | { type: "watching"; session?: string; active?: boolean; device?: PresenceDevice }
  | { type: "sent"; session: string; device: PresenceDevice; at?: number }
  | { type: "resolved"; session: string; id?: string };

const isPresenceDevice = (value: unknown): value is PresenceDevice =>
  value === "desktop" || value === "web" || value === "ios";

const nonEmpty = (value: unknown) => (typeof value === "string" && value ? value : undefined);

const finite = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const readMessage = S.decodeUnknownOption(S.Record(recordKey, S.Unknown));
function parse(message: string): Record<string, unknown> | null {
  try {
    return Option.getOrNull(readMessage(JSON.parse(message)));
  } catch {
    return null;
  }
}

export function deviceReport(message: string): DeviceReport | undefined {
  const said = parse(message);
  if (said === null) return undefined;
  const session = nonEmpty(said.session);
  const device = isPresenceDevice(said.device) ? said.device : undefined;
  switch (said.type) {
    case "watching": {
      const active = typeof said.active === "boolean" ? said.active : undefined;
      return { type: "watching", session, active, device };
    }
    case "sent":
      if (!session || !device) return undefined;
      return { type: "sent", session, device, at: finite(said.at) };
    case "resolved":
      return session ? { type: "resolved", session, id: nonEmpty(said.id) } : undefined;
  }
}
