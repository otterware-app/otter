// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it } from "vite-plus/test";

import { readText } from "./read-text.ts";

const readFromItsSourceAlone = new Function(
  "ref",
  `return (${readText.toString()})(ref)`,
) as typeof readText;

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "innerText", {
    configurable: true,
    get(this: HTMLElement) {
      return this.textContent;
    },
  });
  Element.prototype.checkVisibility = function () {
    return !this.closest("[hidden]");
  };
});

afterEach(() => {
  document.body.innerHTML = "";
});

function read(html: string) {
  document.body.innerHTML = html;
  const refs = new Map([["r", document.body.firstElementChild!]]);
  Object.assign(globalThis, { __otterRefs: refs });
  return readFromItsSourceAlone("r");
}

const cases: [string, string, string][] = [
  ["lines and spaces as they are", "<pre>Grüße,\n\n  • ß\tEnde</pre>", "Grüße,\n\n  • ß\tEnde"],
  ["a field's value", "<textarea>one\n two</textarea>", "one\n two"],
  ["never a password", `<input type="password" value="secret">`, "••••"],
  ["never one shown as text", `<input autocomplete="new-password" value="secret">`, "••••"],
  ["nothing of an element since hidden", "<p hidden>secret</p>", ""],
  ["nothing of a hidden field", `<input type="hidden" value="token">`, ""],
];
it.each(cases)("reads %s", (_name, html, text) => {
  expect(read(html)).toBe(text);
});

it("reads the page with its web components, without their styles or its fields' values", () => {
  read(`<p>Page</p><input value="typed"><x-letter></x-letter>`);
  document.querySelector("x-letter")!.attachShadow({ mode: "open" }).innerHTML =
    "<style>p{}</style><p>Letter</p>";
  expect(readFromItsSourceAlone(null)).toBe("Page\nLetter");
});

it("says when an element is gone", () => {
  read("<p>A</p>");
  document.body.innerHTML = "";
  expect(readFromItsSourceAlone("r")).toBeNull();
});
