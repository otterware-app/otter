import { expect, it } from "vite-plus/test";
import type { MessageSummary } from "../../client/types.ts";
import { frequentSenders } from "./frequent-senders.ts";

const thread = (...emails: string[]) =>
  ({ threadSenders: emails.map((email) => ({ name: "", email })) }) as MessageSummary;

it("ranks who writes most, then by name, without the user's own addresses", () => {
  const people = frequentSenders(
    [
      thread("b@example.test", "ME@example.test"),
      thread("a@example.test", "C@example.test"),
      thread("c@example.test", "alias@example.test", ""),
    ],
    { email: "me@example.test", sendAs: ["Alias@example.test"] },
  );
  expect(people).toEqual([
    { email: "c@example.test", name: "C@example.test", count: 2 },
    { email: "a@example.test", name: "a@example.test", count: 1 },
    { email: "b@example.test", name: "b@example.test", count: 1 },
  ]);
});

it("reads the sender of a message without a thread, and offers six people at most", () => {
  const lone = { fromName: "Zoe", fromEmail: "zoe@example.test" } as MessageSummary;
  expect(frequentSenders([lone], {})).toEqual([
    { email: "zoe@example.test", name: "Zoe", count: 1 },
  ]);
  const many = thread(...Array.from({ length: 9 }, (_, i) => `p${i}@example.test`));
  expect(frequentSenders([many], {})).toHaveLength(6);
});
