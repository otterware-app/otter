export {
  MailProtocolError,
  type Connector,
  type MailAuth,
  type MailErrorKind,
  type ServerOptions,
} from "./common.ts";
export {
  openImap as connectImap,
  ScopedImapClient as ImapClient,
  ImapError,
  type CopyResult,
  type FetchQuery,
  type IdleSession,
  type ImapFolder,
  type MailboxStatus,
  type ImapOptions,
  type ImapUpdate,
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
  connectSmtp,
  sendMail,
  SmtpClient,
  SmtpError,
  type SmtpEnvelope,
  type SmtpOptions,
  type SmtpReply,
  type SmtpSendResult,
} from "./smtp/client.ts";
export { parseMessage, type ParsedAttachment, type ParsedMessage } from "./mime.ts";
