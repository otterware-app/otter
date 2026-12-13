const linux = window.desktopBridge.platform === "linux";
const web = window.desktopBridge.platform === "web";

const computer = linux || web ? "computer" : "Mac";

export const osNames = {
  computer,
  device: web ? "browser" : computer,
  system: linux ? "Linux" : "macOS",
};
