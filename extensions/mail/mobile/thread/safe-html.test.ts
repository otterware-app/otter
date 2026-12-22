// @vitest-environment jsdom
import { describe, expect, it } from "vite-plus/test";
import { safeHtml } from "./safe-html.ts";

const PNG = "data:image/png;base64,AA==";
const dark = (html: string, images: Record<string, string> = {}) => safeHtml(html, false, images);

describe("a message's HTML, made safe to show", () => {
  it("drops active content with everything inside it, and unwraps unknown tags", () => {
    expect(dark("<script>x()</script><style>p{}</style><form><p>in a form</p></form>")).toBe("");
    expect(dark("<svg><p>drawn</p></svg><custom-tag>kept <b>bold</b></custom-tag>")).toContain(
      "kept <b>bold</b>",
    );
    expect(dark("a<!-- comment -->b &lt;i&gt;")).toBe("ab &lt;i&gt;");
  });

  it("keeps only the listed attributes", () => {
    expect(dark('<p dir="rtl" align="center" onclick="x()" class="c" id="i">hi</p>')).toBe(
      '<p align="center" dir="rtl">hi</p>',
    );
  });

  it("keeps web, mail, phone and message links", () => {
    expect(dark('<a href=" https://example.test ">web</a>')).toBe(
      '<a href="https://example.test">web</a>',
    );
    expect(dark('<a href="MAILTO:a@example.test">mail</a>')).toContain("MAILTO:");
    expect(dark('<a href="javascript:alert(1)">bad</a><a>none</a>')).toBe("<a>bad</a><a>none</a>");
  });

  it("shows web and inline images without a referrer, and never another scheme", () => {
    const images = { logo: PNG };
    expect(dark('<img alt="l" src="CID:<Logo>">', images)).toBe(
      `<img alt="l" src="${PNG}" referrerpolicy="no-referrer">`,
    );
    expect(dark('<img src="https://example.test/a.png">')).toContain("no-referrer");
    expect(dark('<img src="cid:missing"><img src="file:///a"><img src="cid:">', images)).toBe(
      "<img><img><img>",
    );
  });

  it("keeps layout styles always and colors only in light mode, without functions that load", () => {
    const html = '<p style="color: red; padding: 4px; position: fixed; width: var(--w)">x</p>';
    expect(dark(html)).toBe('<p style="padding: 4px;">x</p>');
    expect(safeHtml(html, true, {})).toBe('<p style="color: red; padding: 4px;">x</p>');
  });

  it("turns a fixed table width into a limit, so the table can shrink", () => {
    expect(dark('<table width="600"></table>')).toBe(
      '<table style="width: 100%; max-width: 600px;"></table>',
    );
    expect(dark('<table style="width: 320px"></table>')).toBe(
      '<table style="width: 100%; max-width: 320px;"></table>',
    );
    expect(dark('<table width="50%"></table>')).toBe('<table width="50%"></table>');
  });
});
