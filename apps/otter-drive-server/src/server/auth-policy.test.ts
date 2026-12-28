import { expect, it } from "vite-plus/test";
import { normalizeEmail } from "./auth-policy";
it("compares addresses without case or surrounding space", () => {
  expect(normalizeEmail(" Person@Example.com ")).toBe("person@example.com");
});
