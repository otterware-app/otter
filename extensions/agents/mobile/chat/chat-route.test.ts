import { describe, expect, it } from "vite-plus/test";

import { chatRouteAction } from "./chat-route.ts";

describe("a chat's route", () => {
  it("waits to show the chat that replaced it until the screen is in front again", () => {
    const behind = { focused: false, ready: true, exists: true, replacedBy: "original" };
    expect(chatRouteAction(behind)).toBeNull();
    expect(chatRouteAction({ ...behind, focused: true })).toEqual({ replace: "original" });
  });

  it("leaves a chat that's gone, only once in front", () => {
    const gone = { focused: false, ready: true, exists: false, replacedBy: undefined };
    expect(chatRouteAction(gone)).toBeNull();
    expect(chatRouteAction({ ...gone, focused: true })).toBe("leave");
    expect(chatRouteAction({ ...gone, focused: true, ready: false })).toBeNull();
  });
});
