import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  activeDialog,
  dismissDialog,
  openDialog,
  pendingDialog,
  subscribeDialogs,
} from "./dialog-state";

afterEach(dismissDialog);

it("an older confirmation cannot close a new instance of the same form", () => {
  const listener = vi.fn();
  const stop = subscribeDialogs(listener);
  const request = { type: "workspace" } as const;
  openDialog(request);
  const original = activeDialog()!;
  openDialog(request);
  const replacement = activeDialog()!;
  expect(original.id).not.toBe(replacement.id);
  expect(original.current()).toBe(false);
  original.close();
  expect(activeDialog()).toBe(replacement);
  expect(listener).toHaveBeenCalledTimes(2);
  stop();
  replacement.close();
  expect(activeDialog()).toBeNull();
  expect(listener).toHaveBeenCalledTimes(2);
});

it("cancels a slow palette command when another dialog opens or the account changes", () => {
  const first = pendingDialog();
  const second = pendingDialog();
  expect(first()).toBe(false);
  expect(second()).toBe(true);
  openDialog({
    type: "send",
    email: { accountId: "account", messageId: "message", subject: "receipt" },
  });
  expect(second()).toBe(false);
  const email = activeDialog()!;
  dismissDialog();
  expect(email.current()).toBe(false);
  const third = pendingDialog();
  dismissDialog();
  expect(third()).toBe(false);
});
