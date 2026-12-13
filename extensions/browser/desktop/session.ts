import { session, webContents, type Session, type WebContents } from "electron";

export const BROWSER_PARTITION = "persist:browser";

export function getBrowserSession(): Session {
  return session.fromPartition(BROWSER_PARTITION);
}

export function focusedBrowserPage(): WebContents | null {
  const focused = webContents.getFocusedWebContents();
  return focused && focused.getType() === "webview" && focused.session === getBrowserSession()
    ? focused
    : null;
}
