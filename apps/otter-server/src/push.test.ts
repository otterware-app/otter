import { runDb } from "./database.ts";

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { agentDevices, devices, invalidate, register, remove } from "./push.ts";
import type { Env } from "./env.ts";
import type { PutPushDeviceRequest } from "@otter/contracts/relay";

let db: DatabaseSync;
let env: Env;
const session = {
  id: "phone",
  user: { id: "owner" },
  createdAt: 1,
  expiresAt: Date.now() + 100_000,
};
const registration: PutPushDeviceRequest = {
  token: "a".repeat(64),
  topic: "dev.otterware.mail.dev",
  environment: "sandbox",
  mode: "inbox",
  mailboxes: ["me@example.com"],
};

beforeEach(() => {
  db?.close();
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrations = resolve(import.meta.dirname, "../migrations");
  for (const file of readdirSync(migrations)
    .filter((file) => file.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(resolve(migrations, file), "utf8"));
  db.exec(
    "INSERT INTO user (id,name,email,email_verified,created_at,updated_at) VALUES ('owner','Owner','owner@example.com',1,0,0)",
  );
  db.exec(
    "INSERT INTO linked_accounts (user_id,email,provider,linked_at) VALUES ('owner','me@example.com','gmail',0), ('owner','imap@example.com','imap',0)",
  );
  const prepare = (sql: string) => ({
    bind: (...values: (string | number | null)[]) => ({
      all: async () => ({ results: db.prepare(sql).all(...values) }),
    }),
  });
  env = {
    DB: {
      prepare,
      batch: async (statements: ReturnType<ReturnType<typeof prepare>["bind"]>[]) => {
        db.exec("BEGIN");
        try {
          const results = [];
          for (const statement of statements) results.push(await statement.all());
          db.exec("COMMIT");
          return results;
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
    },
    APNS_SANDBOX_TOPIC: registration.topic,
  } as unknown as Env;
});

describe("push routing store", () => {
  it("rejects another user's unlinked mailbox without writing a device", async () => {
    for (const email of ["stranger@example.com"]) {
      await expect(
        runDb(env, register(env, session, { ...registration, mailboxes: [email] })),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(db.prepare("SELECT * FROM push_devices").all()).toHaveLength(0);
  });

  it("still finds the supported phone alongside an unknown push mode", async () => {
    await runDb(env, register(env, session, registration));
    db.exec(`INSERT INTO push_devices (session_id,user_id,token,topic,environment,mode,expires_at,updated_at)
 SELECT 'other',user_id,'another',topic,environment,'future',expires_at,updated_at FROM push_devices;
 INSERT INTO push_mailboxes (session_id,user_id,email) VALUES ('other','owner','me@example.com')`);
    expect(await runDb(env, devices("owner", "me@example.com", {}))).toContainEqual(
      expect.objectContaining({ session_id: session.id }),
    );
  });

  it("binds each mailbox separately in one registration batch", async () => {
    await runDb(
      env,
      register(env, session, {
        ...registration,
        mailboxes: ["me@example.com", "imap@example.com"],
      }),
    );
    for (const email of ["me@example.com", "imap@example.com"])
      expect(await runDb(env, devices("owner", email, {}))).toHaveLength(1);
  });

  it("registers linked IMAP mailboxes with the same session isolation", async () => {
    await runDb(env, register(env, session, { ...registration, mailboxes: ["imap@example.com"] }));
    expect(await runDb(env, devices("owner", "imap@example.com", {}))).toHaveLength(1);
    expect(await runDb(env, devices("another-user", "imap@example.com", {}))).toHaveLength(0);
  });

  it("rechecks access and notification mode at delivery, and cascades unlink", async () => {
    await runDb(env, register(env, session, registration));
    expect(await runDb(env, devices("owner", "me@example.com", {}))).toHaveLength(1);
    expect(await runDb(env, devices("another-user", "me@example.com", {}))).toHaveLength(0);
    expect(await runDb(env, devices("owner", "me@example.com", { mail: "off" }))).toHaveLength(0);
    db.exec("DELETE FROM linked_accounts WHERE email='me@example.com'");
    expect(await runDb(env, devices("owner", "me@example.com", {}))).toHaveLength(0);
    expect(db.prepare("SELECT * FROM push_mailboxes").all()).toHaveLength(0);
  });

  it("a revoked session cannot register after its earlier auth check, including central all-session revocation", async () => {
    await runDb(env, register(env, session, registration));
    await runDb(env, remove("owner", session.id, true));
    await expect(runDb(env, register(env, session, registration))).rejects.toMatchObject({
      status: 401,
    });
    expect(await runDb(env, devices("owner", "me@example.com", {}))).toHaveLength(0);
    await runDb(env, remove("owner", undefined, true));
    await expect(
      runDb(env, register(env, { ...session, id: "unregistered-in-flight" }, registration)),
    ).rejects.toMatchObject({ status: 401 });
    await runDb(
      env,
      register(env, { ...session, id: "new-sign-in", createdAt: Date.now() + 100 }, registration),
    );
    expect(await runDb(env, devices("owner", "me@example.com", {}))).toHaveLength(1);
  });

  it("carries the more restrictive account/device filter without reading any mail", async () => {
    await runDb(env, register(env, session, { ...registration, mode: "all" }));
    expect((await runDb(env, devices("owner", "me@example.com", {})))[0]?.notification_mode).toBe(
      "all",
    );
    expect(
      (await runDb(env, devices("owner", "me@example.com", { mail: "inbox" })))[0]
        ?.notification_mode,
    ).toBe("inbox");
    await runDb(env, register(env, session, registration));
    expect(
      (await runDb(env, devices("owner", "me@example.com", { mail: "all" })))[0]?.notification_mode,
    ).toBe("inbox");
    expect(await runDb(env, devices("owner", "me@example.com", { mail: "off" }))).toHaveLength(0);
  });

  it("doesn't retain expired sessions or let invalid-token cleanup delete a newer rotation", async () => {
    await runDb(env, register(env, session, registration));
    const [old] = await runDb(env, devices("owner", "me@example.com", {}));
    await runDb(env, register(env, session, { ...registration, token: "b".repeat(64) }));
    await runDb(env, invalidate(old!));
    expect(await runDb(env, devices("owner", "me@example.com", {}))).toHaveLength(1);
    await runDb(env, register(env, { ...session, expiresAt: 0 }, registration));
    expect(await runDb(env, devices("owner", "me@example.com", {}))).toHaveLength(0);
  });

  it("filters agent push devices by synced agentNotificationsMode", async () => {
    const agentEnv = {
      ...env,
      APNS_AGENTS_PRODUCTION_TOPIC: "dev.otterware.agents",
    } as Env;
    await runDb(
      env,
      register(agentEnv, session, {
        token: "c".repeat(64),
        topic: "dev.otterware.agents",
        environment: "production",
        mode: "all",
        mailboxes: [],
      }),
    );
    expect(
      (await runDb(env, agentDevices(agentEnv, "owner", {})))[0]?.agent_notification_mode,
    ).toBe("all");
    expect(
      (await runDb(env, agentDevices(agentEnv, "owner", { agents: "needs-you" })))[0]
        ?.agent_notification_mode,
    ).toBe("needs-you");
    expect(await runDb(env, agentDevices(agentEnv, "owner", { agents: "off" }))).toHaveLength(0);
  });
});
