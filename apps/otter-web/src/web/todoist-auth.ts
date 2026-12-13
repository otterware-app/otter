export function prepareTodoistPopup() {
  const popup = window.open("about:blank", "_blank", "popup,width=600,height=760");
  if (!popup) throw new Error("Allow popups for Otter, then connect Todoist again.");
  popup.document.title = "Connecting Todoist…";
  popup.document.body.textContent = "Opening Todoist sign-in…";
  return popup;
}
export function authorizeTodoistPopup(target: Window, url: string): Promise<string> {
  if (target.closed)
    return Promise.reject(new Error("Todoist sign-in was cancelled. Try connecting again."));
  const auth = new URL(url);
  if (auth.origin !== "https://app.todoist.com" || auth.pathname !== "/oauth/authorize")
    return Promise.reject(new Error("Invalid Todoist sign-in URL."));
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      clearInterval(closed);
      clearTimeout(timeout);
      target.close();
    };
    const onMessage = (event: MessageEvent) => {
      if (
        event.source !== target ||
        event.origin !== location.origin ||
        event.data?.type !== "otter:todoist-sign-in" ||
        typeof event.data.url !== "string"
      )
        return;
      cleanup();
      resolve(event.data.url);
    };
    const closed = setInterval(() => {
      if (target.closed) {
        cleanup();
        reject(new Error("Todoist sign-in was cancelled."));
      }
    }, 500);
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("Todoist sign-in timed out. Try again."));
    }, 300000);
    window.addEventListener("message", onMessage);
    target.location.href = url;
  });
}
