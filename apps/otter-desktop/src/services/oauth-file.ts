import * as fs from "node:fs/promises";
import * as path from "node:path";
import { accountStore, logger, oauthTokens } from "@otter/core";

import { appInfo } from "../backend-protocol.ts";
import { requestMain } from "../main-link.ts";

type TokenFile = { version: 1; accounts: Record<string, string> };

export function oauthFile<T extends { accessToken: string; expiresAt: number }>(
  provider: "gmail" | "outlook",
  options: {
    accepts?(): Promise<(tokens: T) => boolean>;
    refresh: Parameters<typeof oauthTokens<T>>[1]["refresh"];
  },
) {
  const issuer = provider === "gmail" ? "Google" : "Microsoft";
  const file = () => path.join(appInfo().stateDir, `${issuer.toLowerCase()}-tokens.json`);
  const tokens = oauthTokens<T>(provider, {
    refresh: options.refresh,
    async read() {
      const store = new Map<string, T>();
      let contents: string;
      try {
        contents = await fs.readFile(file(), "utf-8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return store;
        throw error;
      }
      let fileData: TokenFile;
      try {
        fileData = JSON.parse(contents) as TokenFile;
      } catch {
        throw new Error(`Couldn't open stored ${issuer} sign-ins.`);
      }
      if (
        !fileData?.accounts ||
        typeof fileData.accounts !== "object" ||
        Array.isArray(fileData.accounts)
      ) {
        throw new Error(`Couldn't open stored ${issuer} sign-ins.`);
      }
      const entries = Object.entries(fileData.accounts);
      if (!entries.length) return store;
      const [valid, plains] = await Promise.all([
        options.accepts?.(),
        requestMain("unsealMany", { items: entries.map(([, sealed]) => sealed) }),
      ]);
      for (const [index, [accountId]] of entries.entries()) {
        const plain = plains[index];
        if (plain) {
          try {
            const tokens = JSON.parse(plain) as T;
            if (!valid || valid(tokens)) store.set(accountId, tokens);
            continue;
          } catch {
            // An unreadable grant needs another sign-in. Never log its contents.
          }
        }
        logger.warn("oauth", `Couldn't load stored ${issuer} sign-in`, { accountId });
      }
      return store;
    },
    async write(store: ReadonlyMap<string, T>) {
      const owner = accountStore.captureMailbox();
      const destination = file();
      const accounts: Record<string, string> = {};
      for (const [accountId, tokens] of store) {
        owner.assertActive();
        accounts[accountId] = await requestMain("seal", { text: JSON.stringify(tokens) });
      }
      const body = JSON.stringify({ version: 1, accounts } satisfies TokenFile, null, 2);
      owner.assertActive();
      await fs.writeFile(`${destination}.tmp`, body, { mode: 0o600 });
      owner.assertActive();
      await fs.rename(`${destination}.tmp`, destination);
    },
  });

  return {
    save: tokens.save,
    auth: {
      ...tokens.auth,
      async load() {
        const owner = accountStore.captureMailbox();
        try {
          await tokens.auth.load();
        } catch {
          owner.assertActive();
          // Let the rest of Mail open. A later write must still read the file successfully.
          logger.warn("oauth", `Couldn't open stored ${issuer} sign-ins.`);
        }
      },
    },
  };
}
