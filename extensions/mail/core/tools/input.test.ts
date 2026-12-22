import { expect, it, vi } from "vite-plus/test";
import type { MailAccount, MailLabel } from "@otter/contracts/mail-model";
import { labelId } from "./input.ts";

vi.mock("../operations/mail.ts", () => ({ mail: {} }));

const account: MailAccount = { id: "ann", email: "ann@home.test", name: "Ann" };

it("finds a label named after a built-in property, and says when there is none", () => {
  const label: MailLabel = { id: "Label_1", name: "Constructor", type: "user" };
  expect(labelId(account, [label], "constructor")).toBe("Label_1");
  expect(() => labelId(account, [], "constructor")).toThrow('No label "constructor"');
});
