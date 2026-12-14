import { listen } from "@otter/client/bridge";
import { TITLEBAR_CONTROL_SIZE, TITLEBAR_INSET, WORKSPACE_GAP } from "@otter/ui/lib/workspace";
import "../styles.css";

const rootStyle = document.documentElement.style;
rootStyle.setProperty("--workspace-gap", `${WORKSPACE_GAP}px`);
rootStyle.setProperty("--workspace-titlebar-control-size", `${TITLEBAR_CONTROL_SIZE}px`);
rootStyle.setProperty("--workspace-titlebar-inset", `${TITLEBAR_INSET}px`);

if (!window.desktopBridge) {
  const { webBridge, requireOtterAccount } = await import("../web/bridge");
  window.desktopBridge = webBridge;
  document.documentElement.dataset.platform = "web";
  try {
    await requireOtterAccount();
  } catch (err) {
    // Signing in needs the relay; without it there is nothing to show yet.
    const reason = err instanceof Error ? err.message : String(err);
    const main = document.createElement("main");
    main.style.cssText =
      "font:14px system-ui;display:grid;place-items:center;height:100vh;text-align:center;color:var(--muted-foreground)";
    main.innerHTML = `<div><p style="font-size:18px">Couldn't sign you in to Otter.</p>
      <p>Try again in a moment: <a href="" style="color:inherit">reload</a>.</p>
      <p style="font-size:12px;opacity:.7"></p></div>`;
    main.querySelector("p:last-child")!.textContent = reason;
    document.body.replaceChildren(main);
    throw err;
  }
}

document.documentElement.dataset.windowControls =
  window.desktopBridge.features.windowControls ?? "none";
document.documentElement.toggleAttribute(
  "data-window-glass",
  window.desktopBridge.features.windowGlass,
);
listen("window:fullScreen", (fullScreen: unknown) => {
  document.documentElement.toggleAttribute("data-full-screen", fullScreen === true);
});

const [{ startClient }, { mountApp }] = await Promise.all([
  import("./client-host"),
  import("./app"),
]);
await startClient();
mountApp();
