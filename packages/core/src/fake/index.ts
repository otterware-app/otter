import * as Effect from "effect/Effect";
/**
 * The made-up services `pnpm dev:fake` and `pnpm dev:desktop:fake` open on: a pretend Gmail (with
 * its Calendar), Outlook and Todoist that answer the app's own requests from seeded mailboxes
 * (@otter/shared/demo-mailboxes), a pretend Otter Drive with documents in it, and a pretend
 * relay signed in to a made-up Otter account with scripted agents and their chats, so the app
 * runs with no Google, Microsoft or Otter account, no agent and no network. Their state is a file in the app's own files, so it changes as the app
 * works.
 * Development, and Otter Mail for iPhone's demo mailbox: the shells import this lazily, behind
 * their dev switch (the iPhone's demo, `apps/otter-mail-mobile/src/account/demo.ts`).
 */
import type { Platform } from "@otter/runtime/platform";
import { SESSION_SECRET } from "@otter/runtime/identity/otter-account";
import { installFakeDrive } from "./drive.ts";
import { installFakeGmail } from "./gmail.ts";
import { installFakeOutlook } from "./outlook.ts";
import {
  DEMO_ID_TOKEN,
  DEMO_USER,
  FAKE_RELAY_URL,
  installFakeRelay,
  FakeRelaySocket,
} from "./relay.ts";

export { FAKE_RELAY_URL };
export { withFakeAgents } from "./agent.ts";
/** For tests that drive one service alone. */
export { installFakeDrive, installFakeOutlook };
export { largeGmailAccountId } from "./gmail.ts";

/**
 * Wraps `fetch` with the fakes and returns `platform` signed in to them. `gmailMessages` adds that
 * many made-up messages to the first Gmail mailbox (large-mailbox.ts), for measuring sync.
 */
export async function withFakeServices(
  platform: Platform,
  { gmailMessages = 0 }: { gmailMessages?: number } = {},
) {
  const gmail = await installFakeGmail(
    platform.files,
    { messages: gmailMessages },
    platform.request,
  );
  const outlook = await installFakeOutlook(platform.files, gmail.request);
  const drive = await installFakeDrive(platform.files, outlook.request);
  const request = await installFakeRelay(platform, drive);
  // A browser's session is its cookie: the made-up relay answers who it is, and stays signed out.
  if (platform.relaySession !== "cookie") {
    if (!(await platform.secrets.get(SESSION_SECRET)))
      await platform.secrets.set(
        SESSION_SECRET,
        JSON.stringify({ token: "demo", user: DEMO_USER }),
      );
  }
  return {
    ...platform,
    request,
    google: { ...gmail.google, signInForIdToken: () => Effect.succeed(DEMO_ID_TOKEN) },
    microsoft: outlook.microsoft,
    stageLargeGmailChanges: gmail.stageLargeGmailChanges,
    openRelaySocket: () => new FakeRelaySocket(),
    relayUrl: FAKE_RELAY_URL,
    connect: () => Promise.reject(new Error("The made-up mailbox can't connect to mail servers.")),
  };
}
