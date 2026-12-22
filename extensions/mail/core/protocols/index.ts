import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { connectSmtp as openSmtp, type SmtpOptions } from "./smtp/client.ts";
import { parseMessage as parse } from "./mime.ts";

export {
  MailProtocolError,
  type Connector,
  type MailAuth,
  type MailErrorKind,
  type ServerOptions,
} from "./common.ts";
export {
  connectImap,
  ScopedImapClient as ImapClient,
  ImapError,
  type CopyResult,
  type FetchQuery,
  type IdleSession,
  type ImapFolder,
  type ImapOptions,
  type ImapUpdate,
  type MailboxStatus,
  type SearchCriteria,
  type SelectedMailbox,
  type SpecialUse,
} from "./imap/client.ts";
export {
  decodeHeader,
  inUidRanges,
  parseUidRanges,
  parseUidSet,
  uidSet,
  type BodyStructure,
  type FetchedMessage,
  type ImapAddress,
  type ImapEnvelope,
  type UidRange,
} from "./imap/structures.ts";
export { decodeMailboxName, encodeMailboxName } from "./imap/utf7.ts";
export {
  sendMail,
  SmtpClient,
  SmtpError,
  type SmtpEnvelope,
  type SmtpOptions,
  type SmtpReply,
  type SmtpSendResult,
} from "./smtp/client.ts";
export { type ParsedAttachment, type ParsedMessage } from "./mime.ts";

export const parseMessage = (source: Uint8Array | string) => Effect.runPromise(parse(source));

export function connectSmtp(options: SmtpOptions) {
  const scope = Scope.makeUnsafe();
  const release = Scope.close(scope, Exit.void);
  return Effect.runPromise(
    openSmtp(options).pipe(
      Scope.provide(scope),
      Effect.onError(() => release),
      Effect.map((client) => ({
        quit: () => Effect.runPromise(client.quit().pipe(Effect.ensuring(release))),
      })),
    ),
  );
}
