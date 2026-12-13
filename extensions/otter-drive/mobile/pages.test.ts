import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { openedPage, pageVisit } from "./pages.ts";

const target = { owner: "alice", id: "report", folderId: "shared", version: 1 };
const link = "https://content.example.test/raw/session/temporary";
const page = {
  href: "https://content.example.test/raw/a/report/opaque-version/index.html",
  type: "text/html",
};
const active = () => true;

afterEach(() => vi.useRealTimers());

it("restores only the same account, document, folder and version before cookie expiry", () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const visit = pageVisit(client, target, active);
  visit.remember(link, page);
  expect(visit.opened).toBeNull();
  expect(openedPage(client, target)).toEqual(page);
  for (const change of [{ owner: "bob" }, { id: "other" }, { version: 2 }, { folderId: undefined }])
    expect(openedPage(client, { ...target, ...change })).toBeNull();
  vi.advanceTimersByTime(3.5 * 60 * 60_000);
  expect(openedPage(client, target)).toBeNull();
  client.clear();
});

it("ignores late WebView events when a replacement account reuses the same IDs", () => {
  const client = new QueryClient();
  let current = true;
  const old = pageVisit(client, target, () => current);
  current = false;
  client.clear();
  old.remember(link, page);
  expect(openedPage(client, target)).toBeNull();
  const fresh = { ...page, href: page.href + "#new" };
  pageVisit(client, target, active).remember(link, fresh);
  old.forget();
  expect(openedPage(client, target)).toEqual(fresh);
});

it("an older tab cannot overwrite or forget a more recent opening, and a refused page can be replaced", () => {
  const client = new QueryClient();
  const late = pageVisit(client, target, active);
  const recent = pageVisit(client, target, active);
  recent.remember(link, page);
  late.remember(link, { ...page, href: page.href + "#old" });
  late.forget();
  expect(openedPage(client, target)).toEqual(page);

  const first = pageVisit(client, target, active);
  const retry = pageVisit(client, target, active);
  retry.forget();
  expect(openedPage(client, target)).toBeNull();
  const refreshed = { ...page, href: page.href + "#refreshed" };
  pageVisit(client, target, active).remember(link, refreshed);
  first.forget();
  expect(openedPage(client, target)).toEqual(refreshed);
});

it("drops its own restored address on retry after the WebView process exits", () => {
  const client = new QueryClient();
  const visit = pageVisit(client, target, active);
  visit.remember(link, page);
  visit.forget();
  expect(openedPage(client, target)).toBeNull();
  client.clear();
});

it("doesn't remember a temporary link, another document, an offsite redirect or a local PDF", () => {
  const client = new QueryClient();
  const visit = pageVisit(client, target, active);
  for (const href of [
    link,
    "invalid",
    "file:///raw/a/report/version/file.pdf",
    page.href.replace("report/", "report-two/"),
    page.href.replace("content.example.test", "other.example.test"),
    page.href.replace("content.example.test", "name@content.example.test"),
    "https://content.example.test/raw/a/report/",
  ]) {
    visit.remember(link, { ...page, href });
    expect(openedPage(client, target)).toBeNull();
  }
});
