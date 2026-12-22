import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { ChatMarkdown } from "./markdown";

vi.mock("@otter/extension-browser/ui/store", () => ({ openLink: vi.fn() }));

it("keeps the first number of an ordered list", () => {
  expect(renderToStaticMarkup(<ChatMarkdown text="6063. Otters" />)).toContain('start="6063"');
});
