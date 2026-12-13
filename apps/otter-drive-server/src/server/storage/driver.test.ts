import { expect, it, vi } from "vite-plus/test";
import { deleteKeys, StorageError } from "./driver";
import { r2Driver } from "./r2";

it("deletes each distinct key once, at most eight at a time", async () => {
  const keys = Array.from({ length: 25 }, (_, i) => String(i));
  let active = 0;
  let peak = 0;
  const remove = vi.fn(async (_key: string) => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
  });
  await deleteKeys([], remove);
  expect(remove).not.toHaveBeenCalled();
  await deleteKeys([...keys, ...keys], remove);
  expect(peak).toBe(8);
  expect(remove.mock.calls.map(([key]) => key)).toEqual(keys);
});

it("drains pending and queued deletes before reporting the original provider error", async () => {
  const keys = Array.from({ length: 17 }, (_, i) => String(i));
  const error = new StorageError("Delete denied", 403, "denied");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const finished: string[] = [];
  await expect(
    deleteKeys(keys, async (key) => {
      if (key === "0") throw error;
      if (key === "1") await gate;
      if (key === "8") throw new Error("second failure");
      if (key === "16") release();
      finished.push(key);
    }),
  ).rejects.toBe(error);
  expect(finished.sort()).toEqual(keys.filter((key) => key !== "0" && key !== "8").sort());
});

it("keeps deleting the remaining R2 batches after one fails", async () => {
  const keys = Array.from({ length: 2_001 }, (_, i) => String(i));
  const error = new Error("failed batch");
  const remove = vi.fn(async (_batch: string[]) => {}).mockRejectedValueOnce(error);
  const driver = r2Driver({ delete: remove } as unknown as R2Bucket);
  await expect(driver.delete([...keys, ...keys])).rejects.toBe(error);
  expect(remove.mock.calls.map(([batch]) => batch.length)).toEqual([1_000, 1_000, 1]);
  expect(remove.mock.calls.flatMap(([batch]) => batch)).toEqual(keys);
});
