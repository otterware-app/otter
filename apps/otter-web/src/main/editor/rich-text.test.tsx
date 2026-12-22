// @vitest-environment jsdom
import { createRef } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { RichTextArea, type RichTextRef } from "./rich-text";

afterEach(cleanup);

it("respects a deleted signature across sender changes and restores one copy above the quote", () => {
  const ref = createRef<RichTextRef>();
  const change = vi.fn();
  const compose = (signatureHTML: string) => (
    <RichTextArea
      ref={ref}
      ariaLabel="Message"
      placeholder="Write"
      signatureHTML={signatureHTML}
      initialHTML="<div>My words</div><blockquote>Quoted</blockquote>"
      onBodyChange={change}
    />
  );
  const view = render(compose("<div>First</div>"));
  const html = () => ref.current!.getHTML();
  expect(html()).toMatch(/My words.*First.*Quoted/);
  act(() => ref.current!.setSignature!(undefined));
  expect(html()).not.toContain("First");
  view.rerender(compose("<div>Second</div>"));
  expect(html()).not.toContain("Second");
  act(() => ref.current!.setSignature!("<div>Second</div>"));
  act(() => ref.current!.setSignature!("<div>Personal</div>"));
  expect(html().match(/data-signature/g)).toHaveLength(1);
  expect(html()).toMatch(/My words.*Personal.*Quoted/);
  expect(change).toHaveBeenLastCalledWith(
    expect.objectContaining({ authored: true, signature: expect.stringContaining("Personal") }),
    "edit",
  );
});

it("keeps a reopened draft without a signature and doesn't count a signature as authored text", () => {
  const ref = createRef<RichTextRef>();
  const change = vi.fn();
  render(
    <RichTextArea
      ref={ref}
      ariaLabel="Message"
      placeholder="Write"
      signatureHTML="<div>Default</div>"
      preserveSignature
      initialHTML="<div><br></div>"
      onBodyChange={change}
    />,
  );
  expect(ref.current!.getHTML()).not.toContain("Default");
  act(() => ref.current!.setSignature!("<div>Sign-off</div>"));
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ authored: false }), "edit");
});

it("updates a default signature but keeps a personal edit and the text after an authored quote", () => {
  const ref = createRef<RichTextRef>();
  const compose = (name: string) => (
    <RichTextArea
      ref={ref}
      ariaLabel="Message"
      placeholder="Write"
      signatureHTML={"<div>" + name + "</div>"}
      initialHTML="<div>Before</div><blockquote>Excerpt</blockquote><div>After</div>"
    />
  );
  const view = render(compose("First"));
  view.rerender(compose("Next"));
  expect(ref.current!.getHTML()).toMatch(/Excerpt.*After.*Next/);
  act(() => ref.current!.setSignature!("<div>One off</div>"));
  view.rerender(compose("Another"));
  expect(ref.current!.getHTML()).toMatch(/Excerpt.*After.*One off/);
  expect(ref.current!.getHTML()).not.toContain("Another");
});

it("drops and restores the default signature as the sender changes, asking for each change to be saved as a seed", () => {
  const ref = createRef<RichTextRef>();
  const change = vi.fn();
  const compose = (signatureHTML: string | undefined, initialHTML = "<div>Words</div>") => (
    <RichTextArea
      ref={ref}
      ariaLabel="Message"
      placeholder="Write"
      signatureHTML={signatureHTML}
      initialHTML={initialHTML}
      onBodyChange={change}
    />
  );
  const html = () => ref.current!.getHTML();
  const view = render(compose("<div>First</div>"));
  expect(change).toHaveBeenCalledTimes(1);
  view.rerender(compose(undefined));
  expect(html()).not.toContain("First");
  view.rerender(compose("<div>Second</div>"));
  expect(html()).toMatch(/Words.*Second/);
  expect(change).toHaveBeenCalledTimes(3);
  expect(change).toHaveBeenLastCalledWith(expect.anything(), "seed");
  view.rerender(compose("<div>Second</div>", "<div>Late</div>"));
  expect(html()).not.toContain("Late");
  expect(change).toHaveBeenCalledTimes(3);
  act(() => ref.current!.setSignature!("<div>Personal</div>"));
  change.mockClear();
  view.rerender(compose("<div>Third</div>"));
  expect(html()).toContain("Personal");
  expect(change).not.toHaveBeenCalled();
});

it("seeds content that arrives late, and never over what was typed", () => {
  const ref = createRef<RichTextRef>();
  const change = vi.fn();
  const compose = (initialHTML?: string) => (
    <RichTextArea
      ref={ref}
      ariaLabel="Message"
      placeholder="Write"
      initialHTML={initialHTML}
      onBodyChange={change}
      autoFocus
    />
  );
  const view = render(compose());
  expect(change).not.toHaveBeenCalled();
  view.rerender(compose("<div>Late</div>"));
  expect(ref.current!.getText()).toBe("Late");
  cleanup();
  const typed = render(compose());
  act(() => ref.current!.setHTML("<div>Typed</div>"));
  typed.rerender(compose("<div>Late</div>"));
  expect(ref.current!.getText()).toBe("Typed");
});
