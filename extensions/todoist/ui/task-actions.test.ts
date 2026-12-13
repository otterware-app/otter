import { expect, it, vi } from "vite-plus/test";
import { taskActions } from "./task-actions";

vi.mock("@otter/ui/components/toast", () => ({ toast: { error: vi.fn() } }));

it("retains both idempotency keys through failure, then consumes them after success", async () => {
  const report = vi.fn();
  const success = vi.fn();
  const pending = vi.fn();
  const actions = taskActions(() => true, pending, report);
  const send = vi.fn(async (_request: string, _move: string) => {});
  send.mockRejectedValueOnce(new Error("offline"));
  await expect(actions.submit("task", send, success)).rejects.toThrow("offline");
  expect(report).toHaveBeenCalledOnce();
  expect(success).not.toHaveBeenCalled();
  await actions.submit("task", send, success);
  await actions.submit("task", send, success);
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1]);
  expect(send.mock.calls[0]![0]).not.toBe(send.mock.calls[0]![1]);
  expect(send.mock.calls[1]).not.toEqual(send.mock.calls[2]);
  expect(success).toHaveBeenCalledTimes(2);
  expect(actions.busy()).toBe(false);
  expect(pending).toHaveBeenLastCalledWith(false);
});

it.each(["ok", "error"])(
  "blocks duplicate submissions and ignores %s after the dialog is replaced",
  async (result) => {
    let current = true;
    const report = vi.fn();
    const success = vi.fn();
    const actions = taskActions(() => current, vi.fn(), report);
    const stale = actions.submit(
      "add reminder",
      async () => {
        if (result === "error") throw new Error("old error");
      },
      success,
    );
    const send = vi.fn(async () => {});
    actions.run("submit editor", send, success);
    expect(actions.busy()).toBe(true);
    current = false;
    if (result === "error") await expect(stale).rejects.toThrow("old error");
    else await stale;
    await actions.submit("after close", send, success);
    expect(send).not.toHaveBeenCalled();
    expect(success).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  },
);
