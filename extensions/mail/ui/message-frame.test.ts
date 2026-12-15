// @vitest-environment jsdom
import { afterEach, expect, it } from "vite-plus/test";
import { createMessageFrameFit } from "./message-frame";

afterEach(() => document.body.replaceChildren());

function messageFrame(measure: (viewport: number) => number) {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const doc = frame.contentDocument!;
  doc.body.style.margin = "0";
  Object.defineProperty(doc.body, "scrollHeight", {
    get: () => measure(parseFloat(frame.style.height) || 150),
  });
  return { frame, doc, fit: createMessageFrameFit(frame, doc) };
}

it("settles a height media query on the larger size, including after closing a quote", () => {
  let quote = 0;
  const { frame, fit } = messageFrame((height) => (height <= 220 ? 222 : 218) + quote);
  for (let i = 0; i < 10; i++) {
    fit();
    expect(frame.style.height).toBe("222px");
  }
  quote = 400;
  fit();
  expect(frame.style.height).toBe("618px");
  quote = 0;
  for (let i = 0; i < 10; i++) {
    fit();
    expect(frame.style.height).toBe("222px");
  }
});

it("stops growing when a template measures 100vh plus padding", () => {
  const { frame, fit } = messageFrame((height) => height + 5);
  fit();
  const settled = frame.style.height;
  expect(parseFloat(settled)).toBeGreaterThan(150);
  for (let i = 0; i < 10; i++) fit();
  expect(frame.style.height).toBe(settled);
});

it("follows real growth and shrinkage, including small changes, margins and overflow", () => {
  let content = 200;
  const { frame, doc, fit } = messageFrame(() => content);
  Object.defineProperty(doc.documentElement, "offsetHeight", { value: 100 });
  Object.defineProperty(doc.body, "offsetTop", { value: 10 });
  doc.body.style.marginBottom = "2.5px";
  for (const height of [200, 201, 200, 640, 200, 20]) {
    content = height;
    fit();
    expect(frame.style.height).toBe(Math.max(100, height + 13) + "px");
  }
});
