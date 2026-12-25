import * as S from "effect/Schema";
import { imapMailboxKey, type ImapSettings } from "@otter/contracts/mail";
import * as accountStore from "@otter/runtime/connections/account-store";
import { bindCallback, captureBackend } from "@otter/runtime/scope";

import { native } from "./native.ts";

const server = S.Struct({
  host: S.String,
  port: S.Finite,
  security: S.Literals(["tls", "starttls"]),
});
const readBinding = S.decodeUnknownSync(
  S.fromJsonString(
    S.Struct({
      generation: S.String,
      settings: S.Struct({ username: S.String, imap: server, smtp: server }),
    }),
  ),
);
const PREFIX = "imap-password:";

function matches(binding: string, settings: ImapSettings) {
  try {
    const parsed = readBinding(binding);
    return (
      !!parsed.generation &&
      imapMailboxKey(parsed.settings) === imapMailboxKey(settings) &&
      parsed.settings.imap.security === settings.imap.security &&
      parsed.settings.smtp.security === settings.smtp.security
    );
  } catch {
    return false;
  }
}

// The notification service has its own copy of the server settings. A fresh generation
// binds each raw password to one endpoint while keeping the installed Keychain format.
export function imapSecret(service: string, name: string) {
  if (service !== "dev.otterware.mail" || !name.startsWith(PREFIX)) return;
  const id = name.slice(PREFIX.length);
  const marker = PREFIX + "settings:" + id;
  const settings = accountStore.imapSettingsOf(id);
  const active = captureBackend();
  const current = bindCallback(
    () => active() && settings && accountStore.imapSettingsOf(id) === settings,
  );
  const bind = () => {
    if (!current()) throw new Error("The mailbox settings changed.");
    return native.keychainSet(
      service,
      marker,
      JSON.stringify({ generation: crypto.randomUUID(), settings }),
    );
  };
  return {
    async read() {
      if (!settings) return null;
      const before = await native.keychainGet(service, marker);
      if (before !== null && !matches(before, settings)) return null;
      const password = await native.keychainGet(service, name);
      if (!password || (await native.keychainGet(service, marker)) !== before || !current())
        return null;
      // A pre-upgrade grant has no marker. No interruption of a new write creates this state.
      if (before === null) await bind();
      return password;
    },
    async write(password: string) {
      if (!current()) throw new Error("The mailbox settings changed.");
      await native.keychainSet(service, marker, "pending");
      if (!current()) throw new Error("The mailbox settings changed.");
      await native.keychainSet(service, name, password);
      await bind();
    },
    async remove() {
      await native.keychainDelete(service, name);
      await native.keychainDelete(service, marker);
    },
  };
}
