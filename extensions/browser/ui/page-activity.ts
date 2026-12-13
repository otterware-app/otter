import { onBrowser } from "./bridge";
import type { useBrowser } from "./store";

export function watchPageActivity(store: typeof useBrowser) {
  const idle = new Map<number, ReturnType<typeof setTimeout>>();
  const cancel = (pageId: number) => {
    clearTimeout(idle.get(pageId));
    idle.delete(pageId);
  };
  const hasPage = (pageId: number) => store.getState().tabs.some((tab) => tab.pageId === pageId);
  const mark = (pageId: number, working: boolean) => {
    store.setState((state) => ({
      tabs: state.tabs.map((tab) => (tab.pageId === pageId ? { ...tab, working } : tab)),
    }));
  };
  const stopWorking = onBrowser("browser:agentWorking", ({ webContentsId: id, working }) => {
    if (!hasPage(id)) return;
    cancel(id);
    if (working) mark(id, true);
    else {
      // Keep runs of short commands from flashing the indicator between steps.
      idle.set(
        id,
        setTimeout(() => {
          idle.delete(id);
          mark(id, false);
        }, 1500),
      );
    }
  });
  const stopControl = onBrowser("browser:agentControl", ({ webContentsId: id, control }) => {
    if (!hasPage(id)) return;
    store.setState((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.pageId === id ? { ...tab, control: control ?? undefined } : tab,
      ),
    }));
  });
  const stopTabs = store.subscribe((state, prev) => {
    if (state.tabs === prev.tabs) return;
    for (const id of idle.keys()) if (!hasPage(id)) cancel(id);
  });
  return () => {
    stopWorking();
    stopControl();
    stopTabs();
    for (const id of idle.keys()) cancel(id);
    if (store.getState().tabs.some((tab) => tab.working)) {
      store.setState((state) => ({
        tabs: state.tabs.map((tab) => (tab.working ? { ...tab, working: false } : tab)),
      }));
    }
  };
}
