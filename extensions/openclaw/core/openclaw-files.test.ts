import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import { testHttpClient, setTestHost, type Platform } from "@otter/core/testing";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { OpenClawSettings } from "./settings.ts";
import { testAgent } from "./test-agent.ts";

const fixture = vi.hoisted(() => ({ request: vi.fn() }));
setTestHost({
  kind: "desktop",
  appVersion: "test",
  onResume: () => () => {},
} as unknown as Platform);
vi.mock("@openclaw/gateway-client/browser", async (original) => ({
  ...(await original<typeof import("@openclaw/gateway-client/browser")>()),
  GatewayBrowserDeviceAuthLifecycle: class {
    buildPlan = vi.fn();
    acceptHello = vi.fn();
  },
  GatewayProtocolClient: class {
    constructor(private options: { onHello: (hello: object) => void }) {}
    start() {
      this.options.onHello({});
    }
    stop() {}
    request = fixture.request;
  },
}));
const { createOpenClaw } = await import("./openclaw.ts");
const settings = { url: "wss://gateway.test/openclaw" } as OpenClawSettings;
let openclaw = createOpenClaw(testAgent());
afterEach(() => {
  openclaw.shutdown();
  openclaw = createOpenClaw(testAgent());
  fixture.request.mockReset();
});

describe("OpenClaw image previews", () => {
  it("reads remote screenshots through session media assets, including encoded file paths", async () => {
    fixture.request.mockResolvedValue({
      assets: [{ content: btoa("pixels"), mimeType: "image/png" }],
    });
    const file = await Effect.runPromise(
      openclaw.readFile!(settings, "session", "file:///home/agent/test%20image.png"),
    );
    expect(fixture.request).toHaveBeenCalledWith(
      "sessions.files.assets",
      {
        sessionKey: "session",
        path: "/home/agent/test image.png",
        refs: ["test%20image.png"],
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(file).toEqual({
      name: "test image.png",
      mimeType: "image/png",
      data: btoa("pixels"),
      size: 6,
    });
  });

  it("downloads canonical image artifacts over the existing authenticated connection", async () => {
    fixture.request.mockResolvedValue({
      artifact: { title: "Confirmation", mimeType: "image/png" },
      encoding: "base64",
      data: btoa("pixels"),
    });
    const file = await Effect.runPromise(
      openclaw.readFile!(settings, "session", "otter-artifact:managed%3Aimage%3A123"),
    );
    expect(fixture.request).toHaveBeenCalledWith(
      "artifacts.download",
      {
        sessionKey: "session",
        artifactId: "managed:image:123",
      },
      expect.anything(),
    );
    expect(file.data).toBe(btoa("pixels"));
  });

  it("keeps the gateway base path for ticketed downloads without forwarding its token", async () => {
    fixture.request.mockResolvedValue({
      artifact: { title: "Confirmation", mimeType: "image/png" },
      url: "/api/chat/media/outgoing/image/id/full?ticket=one-use",
    });
    const requests: Request[] = [];
    const client = testHttpClient(async (input, init) => {
      requests.push(new Request(input, init));
      return new Response("pixels", { headers: { "Content-Type": "image/png" } });
    });
    const file = await Effect.runPromise(
      openclaw.readFile!(settings, "session", "otter-artifact:managed%3Aimage%3A123").pipe(
        Effect.provideService(HttpClient.HttpClient, client),
      ),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(
      "https://gateway.test/openclaw/api/chat/media/outgoing/image/id/full?ticket=one-use",
    );
    expect(requests[0].headers.has("authorization")).toBe(false);
    expect(requests[0].headers.has("traceparent")).toBe(false);
    expect(requests[0].signal.aborted).toBe(true);
    expect(file.name).toBe("Confirmation");
    expect(file.data).toBe(btoa("pixels"));
  });

  it("opens a PDF the gateway won't send through the Otter plugin", async () => {
    fixture.request.mockImplementation(async (method: string) =>
      method === "sessions.files.get"
        ? { file: { name: "lease.pdf", previewKind: "unsupported", mimeType: "application/pdf" } }
        : { file: { name: "lease.pdf", content: btoa("%PDF") } },
    );
    const file = await Effect.runPromise(
      openclaw.readFile!(settings, "session", "artifacts/lease.pdf"),
    );
    expect(fixture.request).toHaveBeenLastCalledWith(
      "otter.files.get",
      {
        sessionKey: "session",
        path: "artifacts/lease.pdf",
      },
      expect.anything(),
    );
    expect(file).toMatchObject({
      name: "lease.pdf",
      mimeType: "application/pdf",
      data: btoa("%PDF"),
    });

    fixture.request.mockImplementation(async (method: string) => {
      if (method === "sessions.files.get") return { file: { name: "lease.pdf" } };
      throw new Error("unknown method: otter.files.get");
    });
    await expect(
      Effect.runPromise(openclaw.readFile!(settings, "session", "artifacts/lease.pdf")),
    ).rejects.toThrow("update the Otter plugin");
  });

  it("reports denied or unavailable media without treating a remote path as a local file", async () => {
    fixture.request.mockResolvedValue({ assets: [{ error: "outside_session_boundary" }] });
    await expect(
      Effect.runPromise(openclaw.readFile!(settings, "session", "/home/agent/image.png")),
    ).rejects.toThrow("couldn't read this image");
  });
});
