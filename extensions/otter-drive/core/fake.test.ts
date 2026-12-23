import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import { beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { setTestHost, setTestHttpClient, testHttpClient } from "@otter/core/testing";
import { utf8Encode } from "@otter/core/extension-kit";
import { installFakeDrive } from "@otter/core/fake";

import * as drive from "./drive.ts";

const run = Effect.runPromise;

vi.mock("@otter/core/extension-kit", async (original) => ({
  ...(await original<typeof import("@otter/core/extension-kit")>()),
  getOtterUser: () => ({ id: "demo-user" }),
  relayRequest: () =>
    Effect.map(Clock.currentTimeMillis, (now) => ({
      token: "demo-drive",
      expiresAt: now + 3_600_000,
    })),
}));

const files = new Map<string, Uint8Array>();
const secrets = new Map<string, string>();
const platform = {
  files: {
    read: async (path: string) => files.get(path) ?? null,
    write: async (path: string, data: Uint8Array | string) =>
      void files.set(path, typeof data === "string" ? utf8Encode(data) : data),
    remove: async (path: string) => void files.delete(path),
    list: async () => [],
  },
  secrets: {
    get: async (name: string) => secrets.get(name) ?? null,
    set: async (name: string, value: string) => void secrets.set(name, value),
    delete: async (name: string) => void secrets.delete(name),
  },
};

beforeAll(async () => {
  setTestHost(platform as never);
  setTestHttpClient(testHttpClient(await installFakeDrive(platform.files as never)));
  return () => setTestHttpClient();
});

const textOf = async (id: string, version?: number) => {
  const shown = await run(drive.preview(id, undefined, version));
  return "text" in shown ? shown.text : "";
};

describe("the made-up Otter Drive", () => {
  it("is the Otter account's", async () => {
    expect(await run(drive.driveStatus())).toMatchObject({ connected: true });
    expect((await run(drive.me())).userId).toBe("demo-user");
  });

  it("lists the drives, their folders and documents, and what's shared with you", async () => {
    expect((await run(drive.drives())).map((d) => [d.name, d.kind, d.role])).toEqual([
      ["My Drive", "personal", "owner"],
      ["Acme Team", "shared", "editor"],
      ["Board prep", "folder", "viewer"],
    ]);
    expect((await run(drive.folders())).map((f) => f.name)).toContain("Research");
    const reports = await run(drive.artifacts("folder-reports"));
    expect(reports.map((a) => a.title)).toEqual([
      "Q3 board memo",
      "Northwind services agreement (signed)",
    ]);
    expect(reports[0]).toMatchObject({ versionCount: 3, shared: true, role: "owner" });
    expect((await run(drive.artifacts("folder-reports", true))).map((a) => a.title)).toEqual([
      "Q2 board memo",
    ]);
    expect((await run(drive.sharedWithMe())).map((a) => a.title)).toEqual([
      "Hiring plan 2027",
      "Churn by cohort",
    ]);
  });

  it("previews every kind, and an earlier version", async () => {
    expect(await textOf("doc-q3-board-memo")).toContain("## Hiring plan");
    expect(await textOf("doc-q3-board-memo", 1)).not.toContain("## Hiring plan");
    expect((await run(drive.versions("doc-q3-board-memo"))).map((v) => v.number)).toEqual([
      3, 2, 1,
    ]);
    expect((await textOf("doc-competitor-pricing")).trim().split("\n")).toHaveLength(31);
    expect(await run(drive.preview("doc-weekly-signups"))).toMatchObject({
      kind: "image",
      url: expect.stringMatching(/^data:image\/png;base64,iVBOR/),
    });
    const pdf = await run(drive.preview("doc-northwind-agreement"));
    expect(pdf.kind).toBe("frame");
    const page = "url" in pdf ? atob(pdf.url.split(",")[1]!) : "";
    expect(page).toContain("Northwind services agreement</h1>");
    expect(await run(drive.preview("doc-onboarding-config"))).toMatchObject({ kind: "text" });
    expect(await run(drive.preview("doc-churn-by-cohort"))).toMatchObject({ kind: "table" });
  });

  it("saves an edit as a new version, and makes an earlier one current", async () => {
    const edited = await run(
      drive.saveEdit(
        "doc-launch-checklist",
        "folder-launch",
        { text: "# Launch checklist\n\n- [x] Everything\n" },
        { version: 2, count: 2 },
      ),
    );
    expect(edited.current).toMatchObject({ number: 3, label: "Edited in Otter" });
    expect(await textOf("doc-launch-checklist")).toContain("Everything");
    const promoted = await run(drive.promoteVersion("doc-launch-checklist", undefined, 2));
    expect(promoted).toMatchObject({ versionCount: 3, current: { number: 2 } });
  });

  it("uploads, renames, moves, archives and deletes", async () => {
    const made = await run(
      drive.uploadBytes("drive-robin", {
        name: "notes.txt",
        type: "text/plain",
        base64: btoa("Hello"),
      }),
    );
    expect(made).toMatchObject({ title: "notes", versionCount: 1 });
    expect(await textOf(made.id)).toBe("Hello");
    await run(drive.rename(made.id, "drive-robin", "Call notes"));
    const moved = await run(drive.move(made.id, "drive-robin", "folder-research"));
    expect(moved).toMatchObject({ title: "Call notes", folderId: "folder-research" });
    await run(drive.setArchived(made.id, "folder-research", true));
    expect((await run(drive.artifacts("folder-research", true))).map((a) => a.id)).toEqual([
      made.id,
    ]);
    await run(drive.deletePermanently(made.id, "folder-research"));
    expect(await run(drive.artifacts("folder-research", true))).toEqual([]);
    await expect(
      run(drive.rename("doc-board-agenda", "folder-board-prep", "Mine now")),
    ).rejects.toThrow(/only view/);
  });

  it("shares with people and by link", async () => {
    const target = { type: "artifact", id: "doc-q3-board-memo" } as const;
    const before = (await run(drive.sharing(target))) as {
      people: { email: string }[];
      link: { url: string } | null;
    };
    expect(before.link?.url).toMatch(/\/s\//);
    await run(
      drive.sharePeople(target, { emails: ["tom@acme.example"], role: "viewer", notify: true }),
    );
    const after = (await run(drive.setShareLink(target, null))) as {
      data: { people: { email: string }[]; link: unknown };
    };
    expect(after.data.link).toBeNull();
    expect(after.data.people.map((p) => p.email)).toContain("tom@acme.example");
    const folder = (await run(drive.sharing({ type: "folder", id: "folder-launch" }))) as {
      drive: { name: string; memberCount: number };
    };
    expect(folder.drive).toEqual({
      id: "drive-acme",
      name: "Acme Team",
      kind: "shared",
      memberCount: 4,
    });
    expect(await run(drive.suggestPeople("pri"))).toEqual([
      {
        userId: expect.any(String),
        email: "priya@acme.example",
        name: "Priya Natarajan",
        image: null,
      },
    ]);
  });

  it("makes, renames and deletes folders", async () => {
    const { id } = await run(drive.createFolder("drive-robin", "Scratch"));
    await run(drive.updateFolder(id, { name: "Scratch pad", parentId: "folder-reports" }));
    expect((await run(drive.folders())).find((f) => f.id === id)).toMatchObject({
      name: "Scratch pad",
      parentId: "folder-reports",
    });
    await run(drive.deleteFolder(id));
    expect((await run(drive.folders())).some((f) => f.id === id)).toBe(false);
  });
});
