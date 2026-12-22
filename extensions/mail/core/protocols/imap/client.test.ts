import { gate } from "@otter/runtime/testing";
import * as Effect from "effect/Effect";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import { unlessAborted } from "@otter/runtime/pool";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { FakeStream, tagOf } from "../test/fake-stream.ts";
import { openImap, ImapError, type ImapOptions, type ImapUpdate } from "./client.ts";

const scope = Scope.makeUnsafe();
afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)));
const runProtocol = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Scope.provide(effect, scope));

const options = (stream: FakeStream, extra: Partial<ImapOptions> = {}): ImapOptions => ({
  host: "imap.example.com",
  port: 143,
  security: "starttls",
  auth: { user: "ann@example.com", pass: "pässword" },
  connect: async () => stream,
  ...extra,
});

describe("ImapClient against a pretend server", () => {
  it("upgrades, logs in with PLAIN, and waits for the server before sending a literal", async () => {
    const stream = new FakeStream("* OK ready\r\n", (text, server) => {
      const tag = tagOf(text);
      if (text.includes("CAPABILITY")) {
        const caps = server.tls ? "IMAP4rev1 AUTH=PLAIN" : "IMAP4rev1 STARTTLS LOGINDISABLED";
        return `* CAPABILITY ${caps}\r\n${tag} OK\r\n`;
      }
      if (text.includes("STARTTLS")) return `${tag} OK Begin TLS\r\n`;
      if (text.startsWith(`${tag} AUTHENTICATE PLAIN`)) return "+ \r\n";
      if (text === "AGFubkBleGFtcGxlLmNvbQBww6Rzc3dvcmQ=\r\n") {
        return "A4 OK [CAPABILITY IMAP4rev1 UIDPLUS] Logged in\r\n";
      }
      if (text.includes("APPEND")) return "+ go ahead\r\n";
      if (text.startsWith("From:")) return "A5 OK [APPENDUID 99 7] Stored\r\n";
      return undefined;
    });
    const client = await runProtocol(openImap(options(stream)));
    expect(stream.tls).toBe(true);
    expect([...client.capabilities]).toEqual(["IMAP4REV1", "UIDPLUS"]);

    const stored = await runProtocol(
      client.append("Entwürfe", "From: a\r\n\r\nhi\r\n", {
        flags: ["\\Seen"],
        date: new Date("2026-01-02T03:04:05Z"),
      }),
    );
    expect(stored).toEqual({ uidValidity: 99, uid: 7 });
    expect(stream.written.slice(-3)).toEqual([
      'A5 APPEND "Entw&APw-rfe" (\\Seen) "02-Jan-2026 03:04:05 +0000" {15}\r\n',
      "From: a\r\n\r\nhi\r\n",
      "\r\n",
    ]);
  });

  it("says a draft is too large when the server refuses its literal", async () => {
    const stream = new FakeStream("* PREAUTH [CAPABILITY IMAP4rev1] hi\r\n", (text) => {
      const tag = tagOf(text);
      if (text.includes('"Big"')) return `${tag} NO command line limit exceeded\r\n`;
      if (text.includes('"Missing"'))
        return `${tag} NO [TRYCREATE] No such mailbox, whatever its size\r\n`;
      return undefined;
    });
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    await expect(runProtocol(client.append("Big", "From: a\r\n\r\nhi\r\n"))).rejects.toMatchObject({
      kind: "tooLarge",
      message: "The message is larger than imap.example.com accepts.",
    });
    await expect(
      runProtocol(client.append("Missing", "From: a\r\n\r\nhi\r\n")),
    ).rejects.toMatchObject({
      kind: "server",
      code: "TRYCREATE",
    });
  });

  it("asks only for the items wanted, and joins a message split over several answers", async () => {
    const stream = new FakeStream(
      "* PREAUTH [CAPABILITY IMAP4rev1 CONDSTORE QRESYNC ENABLE] hi\r\n",
      (text) => {
        const tag = tagOf(text);
        if (text.includes("ENABLE")) return `* ENABLED QRESYNC\r\n${tag} OK\r\n`;
        return [
          "* VANISHED (EARLIER) 3:4",
          "* 1 FETCH (UID 7 FLAGS (\\Seen))",
          "* 2 FETCH (UID 8 FLAGS ())",
          "* 1 FETCH (UID 7 X-GM-MSGID 12 X-GM-THRID 34 X-GM-LABELS (\\Inbox Work) X-NEW 1)",
          "* 3 FETCH (FLAGS (\\Deleted))",
          `${tag} OK done`,
          "",
        ].join("\r\n");
      },
    );
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    await runProtocol(client.enable(["QRESYNC"]));
    const { messages, vanished } = await runProtocol(
      client.fetchChanges("1:*", { flags: true }, 9n),
    );
    expect(stream.written.at(-1)).toMatch(
      /^A\d+ UID FETCH 1:\* \(UID FLAGS\) \(CHANGEDSINCE 9 VANISHED\)\r\n$/,
    );
    expect(vanished).toEqual([[3, 4]]);
    expect(messages).toEqual([
      {
        seq: 1,
        uid: 7,
        flags: ["\\Seen"],
        gmailId: 12n,
        gmailThreadId: 34n,
        gmailLabels: ["\\Inbox", "Work"],
      },
      { seq: 2, uid: 8, flags: [] },
    ]);

    await runProtocol(
      client.fetch([7, 8], {
        flags: true,
        envelope: true,
        bodyStructure: true,
        internalDate: true,
        size: true,
        modseq: true,
        headers: ["References"],
        source: true,
        textStart: 64,
        gmail: true,
      }),
    );
    expect(stream.written.at(-1)).toContain(
      "UID FETCH 7:8 (UID FLAGS ENVELOPE BODYSTRUCTURE INTERNALDATE RFC822.SIZE MODSEQ " +
        "BODY.PEEK[HEADER.FIELDS (REFERENCES)] BODY.PEEK[] BODY.PEEK[TEXT]<0.64> " +
        "X-GM-MSGID X-GM-THRID X-GM-LABELS)\r\n",
    );
    await runProtocol(client.fetch([7], { headers: true }));
    expect(stream.written.at(-1)).toContain("UID FETCH 7 (UID BODY.PEEK[HEADER])\r\n");
    await runProtocol(client.fetch([7], { headers: [] }));
    expect(stream.written.at(-1)).toContain("UID FETCH 7 (UID)\r\n");

    const sent = stream.written.length;
    expect(await runProtocol(client.fetch([], { flags: true }))).toEqual([]);
    expect(stream.written).toHaveLength(sent);
  });

  it("lists selectable shared and other-user folders outside the personal namespace", async () => {
    const stream = new FakeStream("* PREAUTH [CAPABILITY IMAP4rev1 NAMESPACE] hi\r\n", (text) => {
      const result = text.includes("NAMESPACE")
        ? '* NAMESPACE (("" "/")) (("Users/" "/")) (("#shared/" "/"))'
        : text.includes("Users/")
          ? '* LIST () "/" "Users/Ann/INBOX"'
          : '* LIST (\\Noselect) "/" "#shared/Team"\r\n* LIST () "/" "#shared/Team/Bills"';
      return result + "\r\n" + tagOf(text) + " OK done\r\n";
    });
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    expect((await runProtocol(client.sharedFolders())).map((f) => f.path)).toEqual([
      "Users/Ann/INBOX",
      "#shared/Team/Bills",
    ]);
    expect(stream.written).toEqual([
      "A1 NAMESPACE\r\n",
      'A2 LIST "" "Users/*"\r\n',
      'A3 LIST "" "#shared/*"\r\n',
    ]);
  });

  it("lists folders with their special use, names decoded", async () => {
    const stream = new FakeStream(
      "* PREAUTH [CAPABILITY IMAP4rev1 SPECIAL-USE LIST-EXTENDED] hi\r\n",
      (text) =>
        [
          '* LIST (\\HasNoChildren) "/" "INBOX"',
          '* LIST (\\HasChildren \\Noselect) "/" "[Gmail]"',
          '* LIST (\\HasNoChildren \\Sent) "/" "[Gmail]/Envoy&AOk-s"',
          '* LIST (\\HasNoChildren \\Trash) "/" {7}\r\nCorbeil',
          `${tagOf(text)} OK LIST done`,
          "",
        ].join("\r\n"),
    );
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    const folders = await runProtocol(client.list());
    expect(stream.written[0]).toBe('A1 LIST "" "*" RETURN (SPECIAL-USE)\r\n');
    expect(folders).toEqual([
      {
        path: "INBOX",
        name: "INBOX",
        delimiter: "/",
        flags: ["\\HasNoChildren"],
        specialUse: null,
        selectable: true,
      },
      {
        path: "[Gmail]",
        name: "[Gmail]",
        delimiter: "/",
        flags: ["\\HasChildren", "\\Noselect"],
        specialUse: null,
        selectable: false,
      },
      {
        path: "[Gmail]/Envoyés",
        name: "Envoyés",
        delimiter: "/",
        flags: ["\\HasNoChildren", "\\Sent"],
        specialUse: "\\Sent",
        selectable: true,
      },
      {
        path: "Corbeil",
        name: "Corbeil",
        delimiter: "/",
        flags: ["\\HasNoChildren", "\\Trash"],
        specialUse: "\\Trash",
        selectable: true,
      },
    ]);
  });

  it("tells a refused XOAUTH2 login apart", async () => {
    const stream = new FakeStream(
      "* OK [CAPABILITY IMAP4rev1 SASL-IR AUTH=XOAUTH2] ready\r\n",
      (text) => {
        if (text.includes("AUTHENTICATE XOAUTH2")) return "+ eyJzdGF0dXMiOiI0MDAifQ==\r\n";
        if (text === "\r\n") return "A1 NO [AUTHENTICATIONFAILED] Invalid credentials\r\n";
        return undefined;
      },
    );
    const error = await runProtocol(
      openImap(options(stream, { security: "tls", auth: { user: "a@x", accessToken: "t" } })),
    ).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ImapError);
    expect(error).toMatchObject({
      kind: "auth",
      status: "NO",
      code: "AUTHENTICATIONFAILED",
      serverText: "Invalid credentials",
    });
    expect(stream.closed).toBe(true);
  });

  it("moves without MOVE: copy, flag deleted, expunge just those", async () => {
    const stream = new FakeStream("* PREAUTH [CAPABILITY IMAP4rev1 UIDPLUS] hi\r\n", (text) => {
      const tag = tagOf(text);
      if (text.includes("UID COPY")) return `${tag} OK [COPYUID 5 3:4 10:11] Copied\r\n`;
      if (text.includes("UID EXPUNGE")) return `* 1 EXPUNGE\r\n* 1 EXPUNGE\r\n${tag} OK\r\n`;
      return `${tag} OK\r\n`;
    });
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    const moved = await runProtocol(client.move([4, 3], "Archive"));
    expect(moved).toEqual({
      uidValidity: 5,
      uids: new Map([
        [3, 10],
        [4, 11],
      ]),
    });
    expect(stream.written).toEqual([
      'A1 UID COPY 3:4 "Archive"\r\n',
      "A2 UID STORE 3:4 +FLAGS.SILENT (\\Deleted)\r\n",
      "A3 UID EXPUNGE 3:4\r\n",
    ]);
  });

  it("reports updates while idling and stops cleanly", async () => {
    const stream = new FakeStream(
      "* PREAUTH [CAPABILITY IMAP4rev1 IDLE] hi\r\n",
      (text, server) => {
        if (text.includes("IDLE")) {
          setTimeout(() => server.send("* 4 EXISTS\r\n* 2 FETCH (FLAGS (\\Seen) UID 9)\r\n"), 5);
          return "+ idling\r\n";
        }
        if (text === "DONE\r\n") return "A1 OK IDLE done\r\n";
        return `${tagOf(text)} OK\r\n`;
      },
    );
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    const updates: ImapUpdate[] = [];
    const idle = await runProtocol(client.idle((update) => updates.push(update)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await runProtocol(idle.stop());
    expect(updates).toEqual([
      { type: "exists", count: 4 },
      { type: "fetch", message: { seq: 2, uid: 9, flags: ["\\Seen"] } },
    ]);
    await runProtocol(client.noop());
    expect(stream.written.at(-1)).toBe("A2 NOOP\r\n");
  });

  it("times out when the server goes quiet", async () => {
    const stream = new FakeStream("* PREAUTH [CAPABILITY IMAP4rev1] hi\r\n", () => undefined);
    const client = await runProtocol(openImap(options(stream, { security: "tls", timeoutMs: 20 })));
    await expect(runProtocol(client.noop())).rejects.toMatchObject({ kind: "timeout" });
    expect(client.isOpen).toBe(false);
    await expect(runProtocol(client.noop())).rejects.toMatchObject({ kind: "network" });
  });

  it("says why the server hung up", async () => {
    const stream = new FakeStream("* PREAUTH [CAPABILITY IMAP4rev1] hi\r\n", (_text, server) => {
      server.send("* BYE Shutting down\r\n");
      server.close();
      return undefined;
    });
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    await expect(runProtocol(client.noop())).rejects.toMatchObject({
      kind: "network",
      status: "BYE",
      serverText: "Shutting down",
    });
  });

  it("searches with Gmail's own syntax (X-GM-RAW)", async () => {
    const stream = new FakeStream(
      "* PREAUTH [CAPABILITY IMAP4rev1 X-GM-EXT-1] hi\r\n",
      (text) => `* SEARCH 4 9\r\n${tagOf(text)} OK done\r\n`,
    );
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    expect(
      await runProtocol(client.search({ deleted: false, gmailRaw: "-in:inbox has:nouserlabels" })),
    ).toEqual([4, 9]);
    expect(stream.written.at(-1)).toBe(
      'A1 UID SEARCH UNDELETED X-GM-RAW "-in:inbox has:nouserlabels"\r\n',
    );
  });

  it("closes a socket returned after the opening fiber was interrupted", async () => {
    const stream = new FakeStream("", () => undefined);
    const started = gate();
    const ready = gate();
    const deadline = new AbortController();
    const connecting = runProtocol(
      unlessAborted(
        openImap(
          options(stream, {
            connect: async () => {
              started.resolve();
              await ready.promise;
              return stream;
            },
          }),
        ),
        deadline.signal,
      ),
    );
    await started.promise;
    deadline.abort(new Error("cancelled"));
    await expect(connecting).rejects.toThrow("cancelled");
    ready.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream.closed).toBe(true);
    expect(stream.written).toEqual([]);
  });

  it("closes the underlying socket immediately when openImap is aborted waiting for the greeting", async () => {
    const stream = new FakeStream("", () => undefined);
    const deadline = new AbortController();
    const connecting = runProtocol(
      unlessAborted(Effect.scoped(openImap(options(stream, { security: "tls" }))), deadline.signal),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream.closed).toBe(false);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(connecting).rejects.toThrow("timed out");
    expect(stream.closed).toBe(true);
  });

  it("closes the underlying socket immediately when openImap is aborted during login", async () => {
    const stream = new FakeStream("* OK [CAPABILITY IMAP4rev1] ready\r\n", () => undefined);
    const deadline = new AbortController();
    const connecting = runProtocol(
      unlessAborted(Effect.scoped(openImap(options(stream, { security: "tls" }))), deadline.signal),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream.written.some((line) => line.includes("LOGIN"))).toBe(true);
    expect(stream.closed).toBe(false);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(connecting).rejects.toThrow("timed out");
    expect(stream.closed).toBe(true);
  });

  it("closes the underlying socket immediately when enable is aborted", async () => {
    const stream = new FakeStream(
      "* PREAUTH [CAPABILITY IMAP4rev1 ENABLE CONDSTORE] hi\r\n",
      () => undefined,
    );
    const client = await runProtocol(openImap(options(stream, { security: "tls" })));
    const deadline = new AbortController();
    const enabling = runProtocol(unlessAborted(client.enable(["CONDSTORE"]), deadline.signal));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(stream.written.some((line) => line.includes("ENABLE CONDSTORE"))).toBe(true);
    expect(stream.closed).toBe(false);

    deadline.abort(new DOMException("The request timed out.", "TimeoutError"));
    await expect(enabling).rejects.toThrow("timed out");
    expect(stream.closed).toBe(true);
    expect(client.isOpen).toBe(false);
  });

  it("does not close the socket when the setup signal aborts after openImap and enable succeed", async () => {
    const stream = new FakeStream(
      "* PREAUTH [CAPABILITY IMAP4rev1 ENABLE CONDSTORE] hi\r\n",
      (line) => {
        const tag = line.split(" ")[0]!;
        if (line.includes("ENABLE")) return `* ENABLED CONDSTORE\r\n${tag} OK enabled\r\n`;
        if (line.includes("NOOP")) return `${tag} OK noop\r\n`;
        return undefined;
      },
    );
    const deadline = new AbortController();
    const client = await runProtocol(
      unlessAborted(openImap(options(stream, { security: "tls" })), deadline.signal),
    );
    await runProtocol(unlessAborted(client.enable(["CONDSTORE"]), deadline.signal));

    // Simulates openMessage's finally calling deadline.abort() after handing off the connection.
    deadline.abort(new DOMException("The request was cancelled.", "AbortError"));
    expect(stream.closed).toBe(false);
    expect(client.isOpen).toBe(true);
    await expect(runProtocol(client.noop())).resolves.toBeUndefined();
  });
});
