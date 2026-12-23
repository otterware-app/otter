import { describe, expect, it, vi } from "vite-plus/test";

const log = vi.hoisted(() => vi.fn());
import { setTestHost } from "./test-host.ts";
setTestHost({ log });

import { logger, UserError } from "./logger.ts";
import { MailProtocolError } from "./connections/protocol-errors.ts";

const levelOf = (message: string, error: Error) => {
  log.mockClear();
  logger.failure("handlers", message, error);
  return log.mock.calls[0]![0];
};

describe("a failure while the OpenClaw gateway restarts or is out of reach", () => {
  // OTTER-MAIL-DESKTOP-J, -K and -M: the agent's browser view asks again until the gateway is back.
  it("is the network's doing, not reported as an error", () => {
    expect(
      levelOf("agent:browserEvents failed", new Error("gateway closed (1012): service restart")),
    ).toBe("warn");
    expect(levelOf("agent:browserView failed", new Error("Can't reach the gateway."))).toBe("warn");
    expect(levelOf("agent:cronList failed", new Error("Can't reach your gateway."))).toBe("warn");
    // OTTER-MAIL-DESKTOP-Q: connecting as the Mac wakes, before its network is back.
    expect(levelOf("agent:browserView failed", new Error("The gateway didn't answer."))).toBe(
      "warn",
    );
    expect(
      levelOf(
        "agent:browserEvents failed",
        new Error("otter.browser.events unavailable during gateway restart"),
      ),
    ).toBe("warn");
    expect(
      levelOf(
        "agent:browserView failed",
        new Error("chat.history unavailable during gateway restart"),
      ),
    ).toBe("warn");
  });

  it("still reports what the gateway refused", () => {
    expect(
      levelOf("agent:browserEvents failed", new Error("gateway closed (1008): policy violation")),
    ).toBe("error");
    expect(
      levelOf("agent:browserView failed", new Error("unknown method: otter.browser.events")),
    ).toBe("error");
    expect(levelOf("agent:send failed", new Error("Can't reach the agent server."))).toBe("error");
  });
});

describe("a message bigger than its server takes", () => {
  // OTTER-MAIL-DESKTOP-1E and -1F: GMX refused a draft's APPEND and its send for their size.
  it("is the sender's to change, not reported as an error", () => {
    expect(
      levelOf(
        "gmail:sendMessage failed",
        new MailProtocolError("The message is larger than mail.gmx.net accepts.", "tooLarge"),
      ),
    ).toBe("warn");
    expect(
      levelOf("gmail:saveDraft failed", new MailProtocolError("APPEND failed: NO", "server")),
    ).toBe("error");
  });
});

describe("an error that names the user's files", () => {
  it("is a refusal theirs to settle when it says nothing to report: info, without its message", () => {
    log.mockClear();
    logger.failure(
      "handlers",
      "drive:publish failed",
      new UserError("Synthetic-Tax-Return-2026.pdf is over 100 MB."),
    );
    expect(log.mock.calls).toEqual([["info", "handlers", "drive:publish failed", undefined]]);
  });

  it("reports what it says to, without the names", () => {
    log.mockClear();
    const error = new UserError(
      "Couldn't upload Synthetic-Tax-Return-2026.pdf to Outlook (400).",
      "Couldn't upload an attachment to Outlook (400).",
    );
    logger.failure("handlers", "gmail:sendMessage failed", error, { provider: "outlook" });
    const [level, scope, message, data] = log.mock.calls[0]!;
    expect([level, scope, message, data.tags]).toEqual([
      "error",
      "handlers",
      "gmail:sendMessage failed",
      { provider: "outlook" },
    ]);
    expect(data.error.message).toBe("Couldn't upload an attachment to Outlook (400).");
    expect(data.error.stack).toMatch(
      /^Error: Couldn't upload an attachment to Outlook \(400\)\.\n/,
    );
    expect(data.error.stack).not.toContain("Synthetic");
  });
});
