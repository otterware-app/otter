// @vitest-environment jsdom
import { workspaceSpace } from "@otter/client/places";
import { afterEach, expect, it } from "vite-plus/test";
import {
  forgetLastWorkspace,
  initialLocation,
  loadLastLocation,
  saveLastLocation,
} from "./last-location";

const moduleId = "ext-studio--notes--project";
const project = { accountId: workspaceSpace(moduleId), labelId: "work-notes" };
const first = { owner: "copy-a", ids: new Set([moduleId]) };
const second = { owner: "copy-b", ids: new Set([moduleId]) };

afterEach(() => localStorage.clear());

it("waits for the installed list and only restores the connection for the original copy", () => {
  saveLastLocation(project, first);
  expect(initialLocation()).toBe("installed");
  expect(loadLastLocation()).toBeNull();
  expect(loadLastLocation(second)).toBeNull();
  expect(loadLastLocation({ ...first, ids: new Set() })).toBeNull();
  expect(loadLastLocation(first)).toEqual(project);
  forgetLastWorkspace(first.owner, first.ids);
  expect(loadLastLocation(first)).toEqual(project);
  forgetLastWorkspace(first.owner, new Set());
  expect(initialLocation()).toBeNull();
});

it("rejects unowned workspace locations and isolates late cleanup after switching accounts", () => {
  localStorage.setItem("gmail:last-location", JSON.stringify(project));
  expect(loadLastLocation(first)).toBeNull();
  saveLastLocation(project, second);
  forgetLastWorkspace(first.owner);
  expect(loadLastLocation(second)).toEqual(project);
  forgetLastWorkspace(second.owner);
  saveLastLocation(project);
  expect(initialLocation()).toBeNull();
});

it.each(["demo@example.test", "__ext-mail@example.test", "__calendar__", "__drive__"])(
  "keeps ordinary locations available during startup for %s",
  (accountId) => {
    const location = { accountId, labelId: "home" };
    saveLastLocation(location, first);
    forgetLastWorkspace(first.owner);
    expect(initialLocation()).toEqual(location);
    expect(loadLastLocation()).toEqual(location);
  },
);
