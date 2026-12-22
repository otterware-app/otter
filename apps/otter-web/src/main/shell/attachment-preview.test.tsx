// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { AttachmentPreview, FilePreview, type PreviewFile } from "./attachment-preview";

vi.mock("../features", () => ({ features: { openFiles: true } }));
vi.mock("./markdown", () => ({
  ChatMarkdown: ({ text }: { text: string }) => <article>{text}</article>,
}));
vi.mock("@otter/extension-mail/ui/pdf-viewer", () => ({
  default: ({ name }: { name: string }) => <canvas aria-label={name} />,
}));
vi.mock("./find", () => ({
  isFindKey: (event: KeyboardEvent) => event.key === "f" && event.ctrlKey,
  DomFind: ({ label, focusKey, onClose }: Record<string, never>) => (
    <button data-key={focusKey} onClick={onClose}>
      {label}
    </button>
  ),
}));

const base64 = (text: string) => btoa(text);
const file = (name: string, contents: string, more: Partial<PreviewFile> = {}): PreviewFile => ({
  name,
  mimeType: "",
  size: contents.length,
  load: async () => base64(contents),
  ...more,
});

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});
afterEach(cleanup);

async function open(shown: PreviewFile) {
  const view = render(<FilePreview file={shown} />);
  expect(view.getByLabelText("Loading file")).toBeTruthy();
  await waitFor(() => expect(view.queryByLabelText("Loading file")).toBeNull());
  return view;
}

const pressFind = (view: Awaited<ReturnType<typeof open>>) =>
  fireEvent.keyDown(view.container.firstElementChild!, { key: "f", ctrlKey: true });

it.each([
  ["a.png", "img", "Could not show this image."],
  ["a.mp4", "video", "Could not play this video."],
  ["a.mp3", "audio", "Could not play this audio."],
])("shows %s, can't search it, and says when it can't be shown", async (name, tag, message) => {
  const view = await open(file(name, "\0binary"));
  const media = view.container.querySelector(tag)!;
  expect(media.getAttribute("src")).toBe("blob:preview");
  pressFind(view);
  expect(view.queryByText(`Find in ${name}`)).toBeNull();
  expect(view.queryByLabelText("Show source")).toBeNull();
  fireEvent.error(media);
  expect(view.getByRole("alert").textContent).toContain(message);
  fireEvent.click(view.getByText("Try again"));
  await waitFor(() => expect(view.container.querySelector(tag)).toBeTruthy());
  expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
});

it("shows a PDF", async () => {
  const view = await open(file("a.pdf", "%PDF"));
  await waitFor(() => expect(view.getByLabelText("a.pdf")).toBeTruthy());
});

it("renders untrusted HTML in a frame allowed nothing, and searches only its source", async () => {
  const view = await open(file("a.html", "<h1>Hi</h1>"));
  expect(view.container.querySelector("iframe")!.getAttribute("sandbox")).toBe("");
  pressFind(view);
  expect(view.queryByText("Find in a.html")).toBeNull();
  fireEvent.click(view.getByLabelText("Show source"));
  expect(view.getByText("<h1>Hi</h1>").tagName).toBe("PRE");
  pressFind(view);
  pressFind(view);
  expect(view.getByText("Find in a.html").dataset.key).toBe("2");
  fireEvent.click(view.getByText("Find in a.html"));
  expect(view.queryByText("Find in a.html")).toBeNull();
  expect(document.activeElement).toBe(view.container.firstElementChild);
  fireEvent.click(view.getByLabelText("Show rendered"));
  expect(view.container.querySelector("iframe")).toBeTruthy();
});

it("renders a page in another charset, whose source can't be shown", async () => {
  const view = await open(file("a.html", "caf\xe9"));
  expect(view.container.querySelector("iframe")).toBeTruthy();
  fireEvent.click(view.getByLabelText("Show source"));
  expect(view.getByText("This file is not UTF-8 text.")).toBeTruthy();
});

it("draws tables and Markdown, and their source", async () => {
  const table = await open(file("a.csv", "One,Two\n1,2"));
  expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual([
    "One",
    "Two",
  ]);
  fireEvent.click(table.getByLabelText("Show source"));
  expect(table.container.querySelector("pre")!.textContent).toBe("One,Two\n1,2");
  expect(table.getByLabelText("Show table")).toBeTruthy();
  cleanup();
  const markdown = await open(file("a.md", "# Hi"));
  expect(markdown.getByRole("article").textContent).toBe("# Hi");
  fireEvent.click(markdown.getByLabelText("Show source"));
  expect(markdown.container.querySelector("pre")!.textContent).toBe("# Hi");
  expect(markdown.getByLabelText("Show rendered")).toBeTruthy();
});

it("shows the start of long text, but not over a rendered page", async () => {
  const long = "a".repeat(1024 * 1024 + 1);
  const text = await open(file("a.txt", long));
  expect(text.getByText(/Showing the first 1 MB/)).toBeTruthy();
  expect(text.queryByLabelText("Show source")).toBeNull();
  cleanup();
  const page = await open(file("a.html", long));
  expect(page.queryByText(/Showing the first 1 MB/)).toBeNull();
  fireEvent.click(page.getByLabelText("Show source"));
  expect(page.getByText(/Showing the first 1 MB/)).toBeTruthy();
});

it("says why a file didn't load, then tries again", async () => {
  const load = vi
    .fn()
    .mockRejectedValueOnce(new Error("Offline."))
    .mockRejectedValueOnce("?")
    .mockResolvedValue(base64("text"));
  const view = await open(file("a.txt", "", { load }));
  expect(view.getByText("Offline.")).toBeTruthy();
  fireEvent.click(view.getByText("Try again"));
  await waitFor(() => expect(view.getByText("Could not load this file.")).toBeTruthy());
  fireEvent.click(view.getByText("Try again"));
  await waitFor(() => expect(view.getByText("text")).toBeTruthy());
});

it("refuses binary data as text, and files it has no preview for", async () => {
  const view = await open(file("a.txt", "\0"));
  expect(view.getByText("This file contains binary data.")).toBeTruthy();
  cleanup();
  expect(render(<FilePreview file={file("a.zip", "")} />).container.textContent).toBe(
    "This file type can't be previewed.",
  );
});

it("offers what the file can do, and closes only from its own dialog", async () => {
  const onOpen = vi.fn();
  const onSave = vi.fn();
  const shown = file("a.txt", "text", { onOpen, onSave });
  const inline = await open(shown);
  fireEvent.click(inline.getByLabelText("Open in default app"));
  fireEvent.click(inline.getByLabelText("Save"));
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onSave).toHaveBeenCalledOnce();
  expect(inline.queryByLabelText("Close")).toBeNull();
  cleanup();
  const onClose = vi.fn();
  const dialog = render(<AttachmentPreview file={shown} onClose={onClose} />);
  fireEvent.click(dialog.getByLabelText("Close"));
  expect(onClose).toHaveBeenCalledOnce();
});
