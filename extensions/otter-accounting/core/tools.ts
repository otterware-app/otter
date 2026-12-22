import * as S from "effect/Schema";
import { evaluate, optInt, optStr, type AgentTool } from "@otter/core/extension-kit";
import * as Effect from "effect/Effect";
import { proofSaysSchema } from "@otter/contracts/accounting";
import { formatMoney } from "../shared/money.ts";
import * as accounting from "./accounting.ts";
const readProofSays = S.decodeUnknownSync(proofSaysSchema);

const workspaceNamed = Effect.fnUntraced(function* (name: string | undefined) {
  const all = yield* accounting.workspaces();
  const found = name
    ? all.find((w) => w.id === name || w.name.toLowerCase() === name.toLowerCase())
    : all.length === 1
      ? all[0]
      : undefined;
  if (found) return found;
  const known = all.map((w) => w.name).join(", ") || "none";
  return yield* Effect.fail(
    new Error(
      name ? `No workspace "${name}". Workspaces: ${known}.` : `"workspace" is required: ${known}.`,
    ),
  );
});

const receipt = Effect.fnUntraced(function* (workspace: string, id: string | undefined) {
  const found = (yield* accounting.proofs(workspace)).find((proof) => proof.id === id);
  if (!found) return yield* Effect.fail(new Error(`No receipt "${id ?? ""}" in that workspace.`));
  return found;
});

/** What the agents may read of the ledger, and note of its receipts. Amounts are in minor units (cents). */
export const accountingTools: AgentTool[] = [
  {
    name: "list_ledger_accounts",
    title: "List ledger accounts",
    description:
      "The user's Otter Accounting workspaces (Personal, Holding…), each with its bank, savings, card and cash accounts, their balances how many entries have no category yet, and the money owed between it and others (`moneyOwed`: a positive balance is owed to the user, a negative one is what they owe). Workspaces never mix: a holding's money isn't the user's own to spend. Amounts are integers in the currency's minor unit (1250 in EUR is €12.50).",
    input: { type: "object", properties: {} },
    readOnly: true,
    run: () =>
      Effect.gen(function* () {
        return yield* Effect.forEach(
          yield* accounting.workspaces(),
          (workspace) =>
            Effect.gen(function* () {
              const { accounts, balances, uncategorized } = yield* accounting.overview(
                workspace.id,
              );
              return {
                workspace: workspace.name,
                kind: workspace.kind,
                balances,
                uncategorized,
                accounts: accounts
                  .filter((a) => !a.archived)
                  .map(({ name, kind, currency, institution, balanceMinor, lastBookedOn }) => ({
                    name,
                    kind,
                    currency,
                    institution,
                    balanceMinor,
                    lastBookedOn,
                  })),
                categories: (yield* accounting.categories(workspace.id))
                  .filter((c) => !c.archived)
                  .map((c) => c.name),
                moneyOwed: (yield* accounting.tabs(workspace.id))
                  .filter((t) => !t.archived)
                  .map(({ name, kind, balances, lastOn }) => ({ name, kind, balances, lastOn })),
              };
            }),
          { concurrency: 4 },
        );
      }),
  },
  {
    name: "search_ledger_entries",
    title: "Search ledger entries",
    description:
      "Entries of one Otter Accounting workspace, newest first: bank lines and manual cash entries, with the bank's description, the merchant, category, note and tags. Amounts are integers in minor units, negative for money out. `totals` covers everything that matches, not only the entries returned.",
    input: {
      type: "object",
      properties: {
        workspace: {
          type: "string",
          description: "The workspace's name. Required when the user has several.",
        },
        account: { type: "string", description: "An account's name, to search only it." },
        query: {
          type: "string",
          description: "Words in the description, merchant, counterparty, reference, note or tags.",
        },
        from: { type: "string", description: "First day, YYYY-MM-DD." },
        to: { type: "string", description: "Last day, YYYY-MM-DD." },
        category: {
          type: "string",
          description: 'A category\'s name (its subcategories too), or "none" for uncategorized.',
        },
        direction: { type: "string", enum: ["in", "out"] },
        owed: {
          type: "string",
          description: "A name from moneyOwed: only the entries on that tab.",
        },
        limit: { type: "number", description: "At most this many entries (default 50, max 200)." },
      },
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const workspace = yield* Effect.flatten(
          evaluate(() => workspaceNamed(optStr(args, "workspace"))),
        );
        const [{ accounts }, categories] = yield* Effect.all(
          [accounting.overview(workspace.id), accounting.categories(workspace.id)],
          { concurrency: 4 },
        );
        const named = <T extends { id: string; name: string }>(list: T[], key: string) => {
          const name = optStr(args, key);
          if (!name) return undefined;
          const found = list.find((x) => x.name.toLowerCase() === name.toLowerCase());
          if (!found)
            throw new Error(`No ${key} "${name}". Known: ${list.map((x) => x.name).join(", ")}.`);
          return found.id;
        };
        const direction = yield* evaluate(() => optStr(args, "direction"));
        const tabs = yield* accounting.tabs(workspace.id);
        const list = yield* Effect.flatten(
          evaluate(() =>
            accounting.entries(workspace.id, {
              account: named(accounts, "account"),
              category:
                optStr(args, "category")?.toLowerCase() === "none"
                  ? "none"
                  : named(categories, "category"),
              q: optStr(args, "query"),
              tab: named(tabs, "owed"),
              from: optStr(args, "from"),
              to: optStr(args, "to"),
              direction: direction === "in" || direction === "out" ? direction : undefined,
              limit: optInt(args, "limit", 200) ?? 50,
            }),
          ),
        );
        const accountName = new Map(accounts.map((a) => [a.id, a.name]));
        const categoryName = new Map(categories.map((c) => [c.id, c.name]));
        return {
          workspace: workspace.name,
          totals: list.totals,
          more: list.pagination.nextCursor !== null,
          entries: list.data.map((e) => ({
            date: e.bookedOn,
            account: accountName.get(e.accountId),
            amountMinor: e.amountMinor,
            currency: e.currency,
            description: e.description,
            merchant: e.merchant,
            counterparty: e.counterparty,
            category: e.splits.length
              ? e.splits.map((s) => ({
                  category: s.categoryId ? categoryName.get(s.categoryId) : null,
                  amountMinor: s.amountMinor,
                }))
              : e.categoryId
                ? categoryName.get(e.categoryId)
                : null,
            owed: tabs.find((t) => t.id === e.tabId)?.name,
            note: e.note || undefined,
            tags: e.tags.length ? e.tags : undefined,
          })),
        };
      }),
  },
  {
    name: "get_ledger_forecast",
    title: "Forecast the ledger",
    description:
      "What Otter Accounting expects of one workspace over the next two months, from what recurs in its ledger: each recurring payment or income (its rhythm, the amount expected, when it was last seen and is next due, `late` when due and not seen), every expected entry by date with the account's balance after it, and per account what is left until payday and the day it would go below zero (`shortOn`). Expectations, not entries: none of it has happened. Amounts are integers in minor units, negative for money out.",
    input: {
      type: "object",
      properties: {
        workspace: {
          type: "string",
          description: "The workspace's name. Required when the user has several.",
        },
      },
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const workspace = yield* Effect.flatten(
          evaluate(() => workspaceNamed(optStr(args, "workspace"))),
        );
        const [{ accounts }, forecast] = yield* Effect.all(
          [accounting.overview(workspace.id), accounting.forecast(workspace.id)],
          { concurrency: 4 },
        );
        const account = (id: string | null) => accounts.find((a) => a.id === id)?.name;
        return {
          workspace: workspace.name,
          today: forecast.today,
          until: forecast.until,
          accounts: forecast.accounts.map(({ accountId, ...of }) => ({
            account: account(accountId),
            ...of,
          })),
          thisMonth: forecast.month,
          recurring: forecast.recurring
            .filter((r) => !r.off)
            .map((r) => ({
              name: r.name,
              account: account(r.accountId),
              transferWith: account(r.transferAccountId),
              cadence: r.cadence,
              amountMinor: r.amountMinor,
              currency: r.currency,
              varies: r.varies,
              lastOn: r.lastOn,
              nextOn: r.nextOn,
              late: r.late,
            })),
          expected: forecast.expected.map((e) => ({
            on: e.on,
            name: e.name,
            account: account(e.accountId),
            amountMinor: e.amountMinor,
            balanceAfterMinor: e.balanceMinor,
            late: e.late,
          })),
        };
      }),
  },
  {
    name: "list_receipts_to_match",
    title: "List receipts to match",
    description:
      "The receipts and invoices of one Otter Accounting workspace that aren't on a ledger entry yet. `says` is what was read off one (its total in minor units, the day on it, who issued it), null when nobody has read it: read it with get_receipt, then note it with describe_receipt. `entry` is the ledger entry Otter would match it to, which the user confirms in Accounting.",
    input: {
      type: "object",
      properties: {
        workspace: {
          type: "string",
          description: "The workspace's name. Required when the user has several.",
        },
      },
    },
    readOnly: true,
    run: (args) =>
      Effect.gen(function* () {
        const workspace = yield* Effect.flatten(
          evaluate(() => workspaceNamed(optStr(args, "workspace"))),
        );
        const [waiting, matches] = yield* Effect.all(
          [accounting.proofs(workspace.id, true), accounting.proofMatches(workspace.id)],
          { concurrency: 4 },
        );
        return {
          workspace: workspace.name,
          currency: workspace.currency,
          receipts: waiting.map((proof) => {
            const entry = matches.find((m) => m.proof.id === proof.id)?.entry;
            return {
              receiptId: proof.id,
              name: proof.name,
              type: proof.contentType,
              added: proof.addedAt.slice(0, 10),
              fromEmail: proof.origin?.subject,
              says: proof.says,
              entry: entry && {
                date: entry.bookedOn,
                amountMinor: entry.amountMinor,
                description: entry.merchant ?? entry.description,
              },
            };
          }),
        };
      }),
  },
  {
    name: "get_receipt",
    title: "Download a receipt",
    description:
      "Saves a receipt or invoice kept in Otter Accounting (from list_receipts_to_match) to a file on this device and answers its path, to read what it says. The connected agent also receives supported file content.",
    input: {
      type: "object",
      properties: {
        workspace: { type: "string" },
        receiptId: { type: "string" },
      },
      required: ["receiptId"],
    },
    readOnly: true,
    needsFiles: true,
    run: (args, ctx) =>
      Effect.gen(function* () {
        const workspace = yield* Effect.flatten(
          evaluate(() => workspaceNamed(optStr(args, "workspace"))),
        );
        const proof = yield* Effect.flatten(
          evaluate(() => receipt(workspace.id, optStr(args, "receiptId"))),
        );
        const bytes = yield* accounting.proofBytes(workspace.id, proof.id);
        const path = yield* ctx.caller.files!.save(proof.name, bytes);
        return { path, filename: proof.name, mimeType: proof.contentType, size: bytes.length };
      }),
  },
  {
    name: "describe_receipt",
    title: "Note what a receipt says",
    description:
      "Notes what a receipt or invoice says, after reading it: its total as a positive integer in the currency's minor unit (1250 in EUR is €12.50), its currency, the day printed on it and who issued it. Otter Accounting then finds the ledger entry it's for. Only what the document itself says: leave out what it doesn't.",
    input: {
      type: "object",
      properties: {
        workspace: { type: "string" },
        receiptId: { type: "string" },
        amountMinor: { type: "number", description: "The total paid, in minor units." },
        currency: { type: "string", description: "ISO code, e.g. EUR." },
        issuedOn: { type: "string", description: "The day on it, YYYY-MM-DD." },
        merchant: { type: "string", description: "Who issued it." },
      },
      required: ["receiptId", "amountMinor", "currency"],
    },
    run: (args, ctx) =>
      Effect.gen(function* () {
        const workspace = yield* Effect.flatten(
          evaluate(() => workspaceNamed(optStr(args, "workspace"))),
        );
        const proof = yield* Effect.flatten(
          evaluate(() => receipt(workspace.id, optStr(args, "receiptId"))),
        );
        const says = yield* evaluate(() =>
          readProofSays({
            amountMinor: args.amountMinor,
            currency: optStr(args, "currency")?.toUpperCase(),
            issuedOn: optStr(args, "issuedOn") ?? null,
            merchant: optStr(args, "merchant") ?? null,
          }),
        );
        yield* ctx.confirm(
          `Note in ${workspace.name} that ${proof.name} says ${[
            formatMoney(says.amountMinor, says.currency),
            says.issuedOn,
            says.merchant,
          ]
            .filter(Boolean)
            .join(", ")}`,
        );
        const { data } = yield* accounting.describeProof(workspace.id, proof.id, says);
        const entry = (yield* accounting.proofMatches(workspace.id)).find(
          (m) => m.proof.id === proof.id,
        )?.entry;
        return {
          says: data.says,
          entry: entry
            ? {
                date: entry.bookedOn,
                amountMinor: entry.amountMinor,
                description: entry.description,
              }
            : null,
        };
      }),
  },
];
