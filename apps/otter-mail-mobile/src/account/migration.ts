import { recordKey } from "@otter/contracts/formats";
import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import type { MailAccount } from "@otter/contracts/mail-model";
import type { Platform } from "@otter/runtime/platform";
import type { native } from "@otter/mobile/native";

const optionalText = S.optional(S.String).pipe(
  S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
);
const server = S.StructWithRest(
  S.Struct({ host: S.String, port: S.Finite, security: S.Literals(["tls", "starttls"]) }),
  [S.Record(recordKey, S.Unknown)],
);
const mailbox = S.Struct({
  email: S.String,
  name: optionalText,
  displayName: optionalText,
  color: optionalText,
  signature: optionalText,
  picture: optionalText,
  customPicture: optionalText,
  aliasPictures: S.optional(S.NullOr(S.Record(recordKey, S.String))),
  imap: S.optional(
    S.NullOr(
      S.StructWithRest(S.Struct({ username: S.String, imap: server, smtp: server }), [
        S.Record(recordKey, S.Unknown),
      ]),
    ),
  ),
  outlook: S.optional(S.Unknown),
  parent: S.optional(S.Unknown),
});
const alias = S.StructWithRest(
  S.Struct({ address: S.String, name: optionalText, color: optionalText, signature: optionalText }),
  [S.Record(recordKey, S.Unknown)],
);
const readMailboxes = S.decodeUnknownOption(S.fromJsonString(S.Array(S.Unknown)));
const readMailbox = S.decodeUnknownOption(mailbox);
const isAlias = S.is(alias);
const addressLists = S.optional(
  S.Record(
    recordKey,
    S.Array(S.Unknown).pipe(S.catchDecoding(() => Effect.succeed(Option.some([])))),
  ),
).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined))));
const readAddresses = S.decodeUnknownOption(
  S.fromJsonString(S.Struct({ sendAs: addressLists, aliasMailboxes: addressLists })),
);
export async function importSwiftMailState(
  files: Pick<Platform["files"], "read" | "write">,
  settings: ReturnType<typeof native.existingMailSettings>,
): Promise<void> {
  for (const [path, values] of [
    ["ui-preferences.json", settings.ui],
    ["settings.json", settings.sync],
  ] as const) {
    if (values && Object.keys(values).length && (await files.read(path)) === null)
      await files.write(path, JSON.stringify(values));
  }

  const path = "accounts.json";
  const saved = Option.getOrUndefined(readMailboxes(settings["otter:mailboxes"]));
  if (!saved || (await files.read(path)) !== null) return;

  const addresses = Option.getOrUndefined(readAddresses(settings["otter:addresses"]));
  const accounts = new Map<string, MailAccount>();
  for (const value of saved) {
    const mailbox = Option.getOrUndefined(readMailbox(value));
    if (!mailbox || !mailbox.email.includes("@") || mailbox.parent) continue;
    const email = mailbox.email.toLowerCase();
    accounts.set(email, {
      id: email,
      email,
      name: mailbox.name || email,
      displayName: mailbox.displayName,
      color: mailbox.color,
      signature: mailbox.signature,
      picture: mailbox.picture,
      customPicture: mailbox.customPicture,
      aliasPictures: mailbox.aliasPictures ?? undefined,
      provider: mailbox.imap ? "imap" : mailbox.outlook ? "outlook" : "gmail",
      imap: mailbox.imap ?? undefined,
      sendAs: addresses?.sendAs?.[email]?.filter((v) => typeof v === "string"),
      aliasMailboxes: addresses?.aliasMailboxes?.[email]?.filter(isAlias),
    });
  }
  await files.write(path, JSON.stringify([...accounts.values()]));
}
