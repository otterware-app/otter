import { describe, expect, it } from "vite-plus/test";
import type { MessageSummary } from "../client/types.ts";
import { rowTitle } from "./row-title";

const me = "me@example.test";
const ann = { name: "Ann Lee", email: "ann@example.test" };
const bob = { name: "", email: "bob@example.test" };
const julian = { name: "Rose, Julian", email: "julian@example.test" };
const mine = { name: "Me Myself", email: "ME@example.test" };

function title(message: Partial<MessageSummary>, inDrafts = false) {
  const row = {
    fromName: ann.name,
    fromEmail: ann.email,
    to: "",
    subject: "",
    labelIds: [],
    ...message,
  } as unknown as MessageSummary;
  return rowTitle(row, me, [me], inDrafts);
}

describe("who a row in the message list is about", () => {
  it("names a lone writer in full and several by first name, eliding the middle", () => {
    expect(title({ threadSenders: [ann] }).name).toBe("Ann Lee");
    expect(title({ threadSenders: [ann, mine, julian] }).name).toBe("Ann, me, Julian");
    expect(title({ threadSenders: [ann, bob, julian, mine] }).name).toBe("Ann, …, Julian, me");
    expect(title({ threadSenders: undefined }).name).toBe("Ann Lee");
  });

  it("pictures the last writer other than the user, or the sender", () => {
    expect(title({ threadSenders: [ann, bob, mine] }).picture).toEqual(bob);
    expect(title({ threadSenders: [mine] }).picture).toEqual(ann);
  });

  it("names a draft by its recipients in Drafts, or while no one has written yet", () => {
    const draft = { labelIds: ["DRAFT"], to: "Julian <julian@example.test>, bob@example.test" };
    expect(title(draft)).toMatchObject({
      name: "to Julian, bob",
      picture: { email: julian.email },
      draftKind: "New",
    });
    expect(title({ ...draft, threadSenders: [ann] }).draftKind).toBeUndefined();
    expect(title({ ...draft, threadSenders: [ann] }, true).draftKind).toBe("Reply");
    expect(title({ ...draft, to: "" })).toMatchObject({ name: "", picture: ann });
  });

  it("tells a forward from a reply by its subject", () => {
    const kindOf = (message: Partial<MessageSummary>) =>
      title({ labelIds: ["DRAFT"], ...message }).draftKind;
    expect(kindOf({ subject: " FW: hello", draftInThread: true })).toBe("Forward");
    expect(kindOf({ subject: "fwd: hello" })).toBe("Forward");
    expect(kindOf({ subject: "re: hello" })).toBe("Reply");
    expect(kindOf({ subject: "hello", draftInThread: true })).toBe("Reply");
    expect(kindOf({ subject: "regarding" })).toBe("New");
  });
});
