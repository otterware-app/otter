import type { AccessEntry, Person, Sharing } from "@otter/contracts/drive";
import { describe, expect, it } from "vite-plus/test";

import {
  addRecipients,
  linkDescription,
  pendingInvitation,
  personAccess,
  shareDetails,
  suggestPeople,
} from "./drive-sharing.ts";

function person(name: string): Person {
  return { userId: name, email: `${name}@example.org`, name, image: null };
}

const recipient: AccessEntry = {
  ...person("sam"),
  id: "share-1",
  role: "viewer",
  inheritedFrom: null,
  viaLink: false,
};

const document: Sharing = {
  resource: { id: "brief", type: "artifact", name: "Brief", folderKind: null },
  drive: { id: "team", kind: "shared", name: "Team", memberCount: 2 },
  owner: person("alex"),
  role: "viewer",
  canShare: false,
  people: [recipient],
  link: null,
  inheritedLink: null,
};

describe("sharing recipients", () => {
  it("keeps unique lowercase addresses and leaves rejected entries in the field", () => {
    const next = addRecipients(
      ["sam@example.org"],
      ["Sam@example.org", "<TAY@example.org>", " ", " not-yet ", "invalid@", "tay@example.org"],
    );
    expect(next).toEqual({
      emails: ["sam@example.org", "tay@example.org"],
      draft: "not-yet invalid@",
      invalid: "not-yet",
    });
    expect(pendingInvitation(next, "viewer", false, " ")).toEqual({
      emails: next.emails,
      role: "viewer",
      notify: false,
    });
    expect(
      pendingInvitation({ ...next, draft: " Sam@EXAMPLE.org " }, "viewer", true, "  Hi!  "),
    ).toEqual({
      emails: next.emails,
      role: "viewer",
      notify: true,
      message: "Hi!",
    });
  });

  it("counts a complete draft when submitting without a chip", () => {
    expect(
      pendingInvitation({ emails: [], draft: " Sam@EXAMPLE.org " }, "editor", true, ""),
    ).toEqual({ emails: ["sam@example.org"], role: "editor", notify: true });
    expect(pendingInvitation({ emails: [], draft: " Sam@" }, "editor", true, "")).toBeNull();
  });

  it("excludes owners, existing shares and pending chips before limiting suggestions", () => {
    const names = ["Alex", "Sam", "Tay", "a", "b", "c", "d", "e", "f"];
    expect(
      suggestPeople(names.map(person), document, ["tay@example.org"]).map((p) => p.name),
    ).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("sharing permissions", () => {
  it("lets a direct recipient leave without granting role changes", () => {
    expect(personAccess(document, recipient, "sam")).toEqual({
      self: true,
      canRemove: true,
      canChangeRole: false,
    });
    expect(personAccess(document, recipient, "other").canRemove).toBe(false);
    expect(personAccess(document, { ...recipient, userId: null }, undefined).self).toBe(false);
    expect(personAccess({ ...document, canShare: true }, recipient, "alex").canChangeRole).toBe(
      true,
    );
  });

  it("keeps inherited access read-only, even for an editor", () => {
    const inherited = { ...recipient, inheritedFrom: { id: "parent", name: "Planning" } };
    expect(personAccess({ ...document, canShare: true }, inherited, "sam")).toEqual({
      self: true,
      canRemove: false,
      canChangeRole: false,
    });
  });

  it("distinguishes a drive membership from a direct share in that drive", () => {
    const team: Sharing = {
      ...document,
      resource: { type: "folder", folderKind: "shared", id: "team", name: "Team" },
    };
    expect(personAccess(team, recipient, "sam").canRemove).toBe(false);
    expect(shareDetails(team.resource, team).isDrive).toBe(true);
    expect(shareDetails(document.resource, document).isDrive).toBe(false);
    expect(linkDescription(document)).toBe("Only members of Team and the people added can open it");
    expect(
      linkDescription({ ...document, link: { url: "https://example.org", role: "editor" } }),
    ).toContain("sign in");
  });
});
