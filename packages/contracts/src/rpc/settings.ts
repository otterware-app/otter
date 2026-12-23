import * as S from "effect/Schema";
import { Rpc, RpcGroup } from "effect/rpc";
import { LocalFailure } from "../failures.ts";
import { appSettings, settingsPatch } from "../settings.ts";

const patch = S.StructWithRest(settingsPatch, [S.Record(S.String, S.Unknown)]).check(
  S.makeFilter(
    (value) =>
      Object.keys(value).every((key) => Object.hasOwn(settingsPatch.fields, key)) ||
      "Invalid settings.",
  ),
);

export const Settings = RpcGroup.make(
  Rpc.make("settings:get", { success: appSettings, error: LocalFailure }),
  Rpc.make("settings:set", {
    payload: patch,
    success: appSettings,
    error: LocalFailure,
  }),
);
