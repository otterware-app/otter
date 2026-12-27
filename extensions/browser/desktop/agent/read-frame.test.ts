// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { readFrame } from "./read-frame.ts";

const readFromItsSourceAlone = new Function(
  "prefix",
  `return (${readFrame.toString()})(prefix)`,
) as typeof readFrame;

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "innerText", {
    configurable: true,
    get(this: HTMLElement) {
      return this.textContent;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest("[contenteditable]") !== null;
    },
  });
  Element.prototype.getBoundingClientRect = function () {
    const size = this.hasAttribute("data-empty") ? 0 : 10;
    return { width: size, height: size } as DOMRect;
  };
});

afterEach(() => {
  document.body.innerHTML = "";
});

function read(html: string): string[] {
  document.body.innerHTML = html;
  return readFromItsSourceAlone("s1f0").split("\n");
}

const refs = () =>
  (globalThis as unknown as { __otterRefs: Map<string, Element> }).__otterRefs as Map<
    string,
    Element
  >;

describe("the role of an element", () => {
  const cases: [string, string, string][] = [
    ["an explicit role", `<div role="switch" title="A"></div>`, `- switch "A" [ref=s1f0e1]`],
    ["a link", `<a href="/x">A</a>`, `- link "A" [ref=s1f0e1]`],
    ["an anchor without an address", `<a>A</a>`, `- text: A`],
    ["a button", `<button>A</button>`, `- button "A" [ref=s1f0e1]`],
    ["a summary", `<summary>A</summary>`, `- button "A" [ref=s1f0e1]`],
    ["a heading", `<h3>A</h3>`, `- heading "A"`],
    ["an image with alternative text", `<img alt="A">`, `- img "A"`],
    ["an image without it", `<img alt="">`, ``],
    ["a frame", `<iframe title="A"></iframe>`, `- iframe "A" [ref=s1f0e1]`],
    ["a submit button", `<input type="submit" value="A">`, `- button "A" type=submit [ref=s1f0e1]`],
    ["a reset button", `<input type="reset" value="A">`, `- button "" type=reset [ref=s1f0e1]`],
    ["a hidden input", `<input type="hidden" value="A">`, ``],
    ["a hidden input that takes focus", `<input type="hidden" tabindex="0">`, ``],
    ["an email input", `<input type="email">`, `- textbox "" type=email [ref=s1f0e1]`],
    [
      "something made focusable to be clicked, as a CAPTCHA's image tiles",
      `<div tabindex="0">A</div>`,
      `- button "A" [ref=s1f0e1]`,
    ],
    ["an element kept out of tabbing", `<div tabindex="-1">A</div>`, `- text: A`],
    ["an unknown role", `<div role="banner">A</div>`, `- text: A`],
  ];
  it.each(cases)("reads %s", (_name, html, line) => {
    expect(read(html)).toEqual([line]);
  });

  it("reads an editor once, not each element inside it", () => {
    expect(read(`<div contenteditable><p>A</p></div>`)).toEqual([
      `- textbox "A" [ref=s1f0e1]`,
      `- text: A`,
    ]);
  });
});

describe("the name of an element", () => {
  const cases: [string, string, string][] = [
    ["aria-label", `<button aria-label="L" title="T">A</button>`, "L"],
    ["the elements that label it", `<button aria-labelledby="x y" title="T">A</button>`, "One Two"],
    ["its title", `<button title="T">A</button>`, "T"],
    ["its text, on one line", `<button>A \n  B</button>`, "A B"],
    ["80 characters of it", `<button>${"a".repeat(90)}</button>`, `${"a".repeat(80)}…`],
  ];
  it.each(cases)("is %s", (_name, html, name) => {
    const lines = read(`${html}<i id="x" data-empty>One</i><i id="y" data-empty>Two</i>`);
    expect(lines[0]).toBe(`- button "${name}" [ref=s1f0e1]`);
  });

  it("is a field's label, then its placeholder", () => {
    expect(read(`<label for="a">L</label><input id="a" placeholder="P"><input placeholder="P">`))
      .toMatchInlineSnapshot(`
        [
          "- text: L",
          "- textbox "L" [ref=s1f0e1]",
          "- textbox "P" [ref=s1f0e2]",
        ]
      `);
  });

  it("is empty when its labels are missing", () => {
    expect(read(`<button aria-labelledby="gone also-gone">A</button>`)).toEqual([
      `- button "" [ref=s1f0e1]`,
    ]);
  });
});

it("says what a control holds, never a password", () => {
  expect(
    read(`
      <input value="text">
      <input type="password" value="secret">
      <input type="password">
      <input autocomplete="current-password" value="secret">
      <input value="${"v".repeat(70)}" disabled>
      <input type="checkbox" checked>
      <input type="radio" aria-selected="true">
      <button aria-expanded="true" value="its value">Menu</button>
      <textarea>note</textarea>`),
  ).toMatchInlineSnapshot(`
    [
      "- textbox "" value="text" [ref=s1f0e1]",
      "- textbox "" type=password value="••••" [ref=s1f0e2]",
      "- textbox "" type=password [ref=s1f0e3]",
      "- textbox "" value="••••" [ref=s1f0e4]",
      "- textbox "" value="vvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvvv…" [disabled] [ref=s1f0e5]",
      "- checkbox "" type=checkbox [checked] [ref=s1f0e6]",
      "- radio "" type=radio [unchecked, selected] [ref=s1f0e7]",
      "- button "Menu" [expanded] [ref=s1f0e8]",
      "- textbox "note" value="note" [ref=s1f0e9]",
      "- text: note",
    ]
  `);
});

it("marks the focused control", () => {
  document.body.innerHTML = `<button>A</button>`;
  document.querySelector("button")!.focus();
  expect(readFromItsSourceAlone("s1f0")).toBe(`- button "A" [focused] [ref=s1f0e1]`);
});

it("lists a menu's options under it", () => {
  expect(read(`<select title="S"><option>A</option><option selected>B</option></select>`)).toEqual([
    `- combobox "S" value="B" [ref=s1f0e1]`,
    `  - option "A"`,
    `  - option "B" [selected]`,
  ]);
});

it("nests what a control contains, except in links, buttons, headings and images", () => {
  expect(
    read(`
      <div role="listbox" title="L"><div role="option">A</div></div>
      <a href="/x"><button>inside</button></a>
      <h1><a href="/x">inside</a></h1>
      <section><p>plain</p></section>`),
  ).toEqual([
    `- listbox "L" [ref=s1f0e1]`,
    `  - option "A" [ref=s1f0e2]`,
    `    - text: A`,
    `- link "inside" [ref=s1f0e3]`,
    `- heading "inside"`,
    `- text: plain`,
  ]);
});

it("skips what can't be seen", () => {
  expect(
    read(`
      <script>a</script><style>b</style><noscript>c</noscript><template>d</template>
      <svg><text>e</text></svg>
      <p aria-hidden="true">f</p>
      <p style="display: none">g</p>
      <p style="visibility: hidden">h</p>
      <p data-empty>i</p>
      <div data-empty style="display: contents">seen</div>`),
  ).toEqual([`- text: seen`]);
});

it("reads a shadow tree in place of its host's children", () => {
  document.body.innerHTML = `<div>light</div>`;
  document.querySelector("div")!.attachShadow({ mode: "open" }).innerHTML = `<p>shadow</p>`;
  expect(readFromItsSourceAlone("s1f0")).toBe(`- text: shadow`);
});

it("keeps the elements its refs name", () => {
  read(`<button>A</button><input>`);
  expect([...refs()].map(([ref, el]) => [ref, el.tagName])).toEqual([
    ["s1f0e1", "BUTTON"],
    ["s1f0e2", "INPUT"],
  ]);
});

it("stops after 1501 lines, and says so", () => {
  const lines = read("<p>A</p>".repeat(1600));
  expect(lines).toHaveLength(1502);
  expect(lines.at(-1)).toMatch(/cut/);
});

it("gives what it cuts a ref to read it by, one for each element", () => {
  const long = "a".repeat(170);
  expect(read(`<p>${long}<br>${long}</p><h2>${long}</h2><p>short</p>`)).toEqual([
    `- text: ${"a".repeat(160)}… [ref=s1f0e1]`,
    `- text: ${"a".repeat(160)}… [ref=s1f0e1]`,
    `- heading "${"a".repeat(80)}…" [ref=s1f0e2]`,
    "- text: short",
  ]);
  expect(refs().get("s1f0e1")).toBe(document.querySelector("p"));
});
