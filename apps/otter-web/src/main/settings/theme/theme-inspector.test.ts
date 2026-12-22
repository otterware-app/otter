import { describe, expect, it } from "vite-plus/test";

import { changedThemePaintKinds, type ThemePaintSnapshot } from "./theme-inspector";

const WHITE_PAINT: ThemePaintSnapshot = {
  background: "rgb(255, 255, 255)\nnone",
  border: "rgb(255, 255, 255)\nnone",
  foreground: "rgb(255, 255, 255)\nnone",
};

describe("changedThemePaintKinds", () => {
  it("does not match an identical hardcoded color", () => {
    expect(changedThemePaintKinds(WHITE_PAINT, { ...WHITE_PAINT })).toEqual([]);
  });

  it("reports only paint that changed with the probed token", () => {
    expect(
      changedThemePaintKinds(WHITE_PAINT, {
        ...WHITE_PAINT,
        background: "rgb(1, 254, 167)\nnone",
        foreground: "rgb(1, 254, 167)\nnone",
      }),
    ).toEqual(["background", "foreground"]);
  });
});
