// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { moduleCatalog } from "./catalog";
import { COMPACT_MODULE_COUNT, railLayout } from "./directory";
import { MoreModules } from "./more-modules";

const Empty = () => null;
const { modules } = moduleCatalog(
  Array.from({ length: 16 }, (_, index) => {
    const id = "board-" + index;
    const title = index > 13 ? "Café visits" : "Board " + index;
    return {
      manifest: {
        apiVersion: 1 as const,
        id: "studio" + index + ".board",
        name: title,
        description: "Personal lists",
        dataUse: "Local",
        permissions: ["storage.local"],
        contributes: { modules: [{ id, title, home: "home" }] },
      },
      modules: [{ id, Icon: Empty, Main: Empty, Sidebar: Empty }],
    };
  }),
);
afterEach(cleanup);

it("preserves the full shortcut order and keeps an active overflow module draggable", () => {
  const ordinary = modules.slice(0, COMPACT_MODULE_COUNT);
  expect(railLayout(ordinary, ordinary[1].mode)).toEqual({ buttons: ordinary, more: [] });
  const pinned = modules.slice(0, COMPACT_MODULE_COUNT - 1);
  const rest = modules.slice(pinned.length);
  const last = modules[15];
  const layout = railLayout(modules, last.mode);
  expect(layout.buttons).toEqual([...pinned, last]);
  expect(layout.more).toEqual(rest);
  expect(railLayout(modules, pinned[2].mode).buttons).toEqual(pinned);
  expect(railLayout(modules.slice(0, -1), last.mode).buttons).toEqual(pinned);
  expect(modules.indexOf(last)).toBe(15);
});

it("searches visible modules by title and publisher, clears on close and routes to management", async () => {
  const visible = modules.filter((entry) => entry.id !== "board-4");
  const current = visible[0].mode;
  const onSelect = vi.fn();
  const onManage = vi.fn();
  render(
    <MoreModules
      modules={visible}
      more={railLayout(visible, current).more}
      active={current}
      onSelect={onSelect}
      onManage={onManage}
      shortcut={() => undefined}
      dots={{}}
    />,
  );
  const trigger = screen.getByRole("button", { name: "More modules" });
  fireEvent.click(trigger);
  const search = await screen.findByLabelText("Search modules");
  expect(screen.queryByText("Board 0")).toBeNull();
  expect(screen.getAllByText("Café visits")).toHaveLength(2);
  fireEvent.change(search, { target: { value: "studio4.board" } });
  expect(await screen.findByText("No matching modules")).toBeTruthy();
  fireEvent.change(search, { target: { value: "board 0" } });
  expect(screen.getByText("Board 0")).toBeTruthy();
  fireEvent.change(search, { target: { value: "cafe studio15" } });
  const result = screen.getByRole("option");
  expect(within(result).getByText("studio15.board")).toBeTruthy();
  fireEvent.click(result);
  expect(onSelect).toHaveBeenCalledWith(modules[15].mode);
  fireEvent.click(trigger);
  expect((await screen.findByLabelText<HTMLInputElement>("Search modules")).value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Manage modules" }));
  expect(onManage).toHaveBeenCalledOnce();
  expect(onSelect).toHaveBeenCalledOnce();
});
