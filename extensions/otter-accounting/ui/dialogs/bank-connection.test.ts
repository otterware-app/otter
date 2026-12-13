import { expect, it } from "vite-plus/test";
import type { Feed } from "../../shared/api";
import { bankConnected } from "./bank-connection";

const bank = { country: "BE", name: "Example" };
const feed: Feed = {
  id: "existing",
  accountId: "mine",
  bank,
  status: "expired",
  error: null,
  lastSyncedAt: null,
  validUntil: "2026-02-01T10:00:00Z",
  historyFrom: null,
  pending: [],
};
const wait = { workspace: "workspace", accountId: "mine", bank, before: [feed], tab: null };
const connected = { ...feed, status: "connected" } as const;
it("matches only the requested bank, country and ledger account", () => {
  expect(bankConnected(wait, [{ ...connected, accountId: "other" }])).toBe(false);
  expect(bankConnected(wait, [{ ...connected, bank: { ...bank, country: "FR" } }])).toBe(false);
  expect(bankConnected(wait, [{ ...connected, bank: { ...bank, name: "Unrelated" } }])).toBe(false);
  expect(bankConnected(wait, [feed])).toBe(false);
  expect(bankConnected(wait, [connected])).toBe(true);
});

it("ignores an ordinary sync but accepts renewal or an added connection", () => {
  const renewed = { ...wait, before: [connected] };
  expect(bankConnected(renewed, [{ ...connected, lastSyncedAt: "2026-12-01T00:00:00Z" }])).toBe(
    false,
  );
  expect(bankConnected(renewed, [{ ...connected, validUntil: "2027-02-01T10:00:00Z" }])).toBe(true);
  expect(bankConnected(renewed, [{ ...connected, id: "new" }])).toBe(true);
});
