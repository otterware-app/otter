import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { oldAccountData, readMailboxes } from "./agent-sync.ts";

it("imports mailbox data from other versions without rewriting fields", () => {
  const email = "mail@example.org";
  const imap = { username: email, imap: { security: "future" }, extra: null };
  const aliasPictures = { a: "old", b: { version: 2 } };
  const aliases = [{ address: email, color: null, extra: true }];
  const sendAs = [email];
  expect(
    oldAccountData(
      { aliasMailboxes: { [email]: aliases }, sendAs: { [email]: sendAs } },
      Effect.runSync(
        readMailboxes([
          {
            email,
            provider: "imap",
            imap: JSON.stringify(imap),
            name: null,
            picture: null,
            display_name: null,
            color: null,
            custom_picture: null,
            alias_pictures: JSON.stringify(aliasPictures),
            linked_at: 1,
          },
        ]),
      ),
    ),
  ).toEqual([
    {
      op: "mailbox.add",
      mailbox: {
        email,
        provider: "imap",
        addedAt: 1,
        imap,
        aliasPictures,
        aliasMailboxes: aliases,
        sendAs,
      },
    },
  ]);
});
