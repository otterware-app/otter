import { agentActivity } from "@otter/extension-agents/core/activity";
import { evaluate } from "@otter/runtime/effects";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
/**
 * The made-up agents (the iPhone Agents app's DemoAgent.swift): every kind keeps its own settings
 * and face, but answers from a script with the steps, approvals and questions a real one has, so
 * every part of a chat can be tried without an agent. "ask" or "plan" asks questions first; "send",
 * "run" or "approve" asks before a step; "delegate" waits on a subagent (on two with "both");
 * "background" ends its reply with a command still running (two with "both", untitled with
 * "untitled", awaited with "wait");
 * "fail" fails; "take your time" takes its time. A steer is read after the step running when it's
 * sent; one still unread when the run ends comes back. An OpenClaw gateway's sessions are on its
 * agents, Molty (`main`) and Scout (`research`), and Studio has the session of one chat whose
 * gateway was removed. Files open by what they are (files.ts); sessions not yet chats are in
 * sessions.ts.
 */
import type { CoreExtension } from "@otter/runtime/extensions";
import type {
  AgentSettings,
  ApprovalDecision,
  BackgroundWork,
  ChatProvider,
  Emit,
  SendTurnInput,
  ToolStep,
} from "@otter/contracts/agent-provider";
import { DEMO_AGENTS, DEMO_MODELS, gatewaySession } from "./chats.ts";
import { readFakeFile } from "./files.ts";
import { fakeRelatedSessions, fakeSession, fakeSessions } from "./sessions.ts";
import { scriptedSchedules } from "./schedules.ts";

/** Each kind of agent the extensions bring, run by the script. */
export function withFakeAgents(extensions: readonly CoreExtension[]): CoreExtension[] {
  return extensions.map((extension) => ({
    ...extension,
    activate: (context) =>
      extension.activate?.({
        ...context,
        registerAgent: (type) =>
          context.registerAgent({
            ...type,
            create: (agent) =>
              scriptedAgent(agent.id, type.kind) as unknown as ReturnType<typeof type.create>,
          }),
      }),
  }));
}

const SKILLS = [
  {
    name: "triage",
    description: "Sort today's mail into what needs you and what doesn't",
    category: "Mail",
  },
  { name: "brief", description: "A morning brief of mail and calendar", category: "Mail" },
  { name: "draft-reply", description: "Draft a reply in your voice", category: "Writing" },
];

const FINAL = `Here's where things stand.

## What's decided

- Offline search ships **before the redesign**
- Thursday's meeting moves to **2pm**, as Tom asked

## Still open

| Item | Owner | Due |
| --- | --- | --- |
| Hiring plan | You | Wed |
| Agenda | Priya | Thu |

Source: [the draft agenda](notes/q4-agenda.md).

If you want, I can draft the note to the team:

\`\`\`sh
gog draft --to platform@acme.example --subject "Q4 planning at 2pm"
\`\`\`

Say *send it* and I'll ask before it goes out.`;

/** What each kind's settings page reads of a connected agent, beside its settings. */
const SETTINGS_VIEW: Record<string, Record<string, unknown>> = {
  openclaw: {
    hasToken: true,
    pairingRequest: null,
    fullAccess: { allowed: true, request: null },
    owner: true,
  },
  hermes: { hasKey: true },
  varys: { paired: true, relay: "off" },
};

const setup = (model: string | null) => ({
  model,
  fallbacks: null,
  thinking: null,
  fast: null,
  utilityModel: null,
});

const THINKING = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
];

/** What each kind's settings page asks of a connected agent beyond chatting: OpenClaw's gateway agents and their models. */
const SETTINGS_CALLS: Record<string, Record<string, unknown>> = {
  openclaw: {
    models: () =>
      evaluate(() => ({
        defaults: setup("anthropic/claude-opus-5.5"),
        agents: [
          { id: "main", name: "Molty", avatar: null, emoji: null, ...setup(null) },
          { id: "research", name: "Scout", avatar: null, emoji: "🔭", ...setup("openai/gpt-5.5") },
        ],
        models: [
          {
            id: "anthropic/claude-opus-5.5",
            name: "Claude Opus 5.5",
            thinkingLevels: THINKING,
            thinkingDefault: "medium",
            fast: false,
          },
          {
            id: "openai/gpt-5.5",
            name: "GPT-5.5",
            thinkingLevels: THINKING,
            thinkingDefault: "medium",
            fast: true,
          },
        ],
      })),
    change: () => evaluate(() => {}),
  },
};

/** The gateway's agent a new chat starts on, as OpenClaw picks it: the chosen one while it's on, else the first on. */
function startingAgent(id: string, settings: AgentSettings): string {
  const { model, disabledAgents } = settings as { model?: string; disabledAgents?: string[] };
  const off = new Set(disabledAgents);
  const agents = (DEMO_MODELS[id] ?? []).map((m) => m.slug);
  return [model, ...agents].find((a) => a && !off.has(a)) ?? "main";
}

export function scriptedAgent(id: string, kind: string): ChatProvider<AgentSettings> {
  const runs = new Map<string, Deferred.Deferred<void>>();
  const steers = new Map<string, string[]>();
  const waiting = new Map<string, Deferred.Deferred<string>>();
  const activity = agentActivity();
  let background: BackgroundWork[] = [];
  let tellBackground: ((work: BackgroundWork[]) => void) | undefined;
  const leave = (work: BackgroundWork) => {
    background = background.filter(({ sessionId }) => sessionId !== work.sessionId);
    if (work.commands.length > 0) background.push(work);
    tellBackground?.([...background]);
    if (work.commands.length > 0)
      activity.after(45_000, () => {
        if (background.includes(work)) leave({ ...work, commands: work.commands.slice(1) });
      });
  };
  const asked = (key: string) =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<string>();
      waiting.set(key, answer);
      try {
        return yield* Deferred.await(answer);
      } finally {
        waiting.delete(key);
      }
    });
  const run = Effect.fnUntraced(function* (
    input: SendTurnInput,
    settings: AgentSettings,
    emit: Emit,
  ) {
    const { requestId } = input;

    const say = Effect.fnUntraced(function* (text: string) {
      for (const word of text.split(" ")) {
        yield* Effect.sleep(28);
        emit({ requestId, type: "delta", text: `${word} ` });
      }
      return true;
    });
    const look = Effect.fnUntraced(function* (
      stepId: string,
      toolStep: ToolStep,
      output: string,
      ms: number,
    ) {
      emit({ requestId, type: "tool", id: stepId, step: toolStep });
      yield* Effect.sleep(ms);
      emit({ requestId, type: "toolResult", id: stepId, output });
    });
    const step = Effect.fnUntraced(function* (
      stepId: string,
      toolStep: ToolStep,
      output: string,
      ms: number,
    ) {
      yield* look(stepId, toolStep, output, ms);
      for (const [i, steer] of (steers.get(requestId)?.splice(0) ?? []).entries()) {
        const search = {
          kind: "search" as const,
          title: `Searched mail for “${steer.slice(0, 28)}”`,
        };
        yield* say(`Noted: “${steer.slice(0, 60)}”. Let me check that first.`);
        yield* look(`${stepId}-steer-${i}`, search, '{"threads": 2}', 900);
      }
    });

    let { sessionId } = input;
    if (!sessionId) {
      const session = `demo-${requestId.slice(0, 8)}`;
      sessionId =
        kind === "openclaw" ? gatewaySession(startingAgent(id, settings), session) : session;
      emit({ requestId, type: "session", sessionId });
    }
    const text = input.input.toLowerCase();
    yield* Effect.sleep(500);
    if (text.includes("fail")) {
      emit({
        requestId,
        type: "error",
        message: "The agent stopped answering: the request timed out.",
      });
      return false;
    }
    if (text.includes("background")) {
      const titles = text.includes("both")
        ? ["Watch release publication", "Build the docs"]
        : ["Watch release publication"];
      const startedAt = Date.now();
      leave({
        sessionId,
        waiting: text.includes("wait"),
        commands: titles.map((title, i) => ({
          id: `${requestId}-${i}`,
          ...(!text.includes("untitled") && { title }),
          startedAt,
        })),
      });
      return yield* say("All three PRs are merged. I'll confirm once the release is published.");
    }
    if (text.includes("delegate")) {
      const subagents = text.includes("both")
        ? ["Research venue prices", "Check flight times"]
        : ["Research venue prices"];
      yield* say(`I'll hand ${subagents.length > 1 ? "these" : "this"} off and wait.`);
      emit({ requestId, type: "waiting", subagents });
      yield* Effect.sleep(6_000);
      emit({ requestId, type: "waiting", subagents: null });
      return yield* say(
        "\n\nBack from the subagents: the Alfama venue is €40 a night cheaper, and the 9:40 TAP flight lands before noon.",
      );
    }
    if (text.includes("ask") || text.includes("plan")) {
      yield* say("Before I plan it, two things I can't tell from here.");
      const questionId = `q-${requestId.slice(0, 6)}`;
      emit({
        requestId,
        type: "question",
        question: {
          id: questionId,
          expiresAt: Date.now() + 60 * 60_000,
          questions: [
            {
              id: "when",
              header: "Timing",
              question: "When should the offsite happen?",
              options: [
                {
                  label: "Second week of December",
                  description: "Before the holidays; flights are cheaper",
                },
                { label: "Mid January", description: "After the release freeze" },
              ],
              multiSelect: false,
              secret: false,
            },
            {
              id: "who",
              header: "People",
              question: "Who's coming?",
              options: [{ label: "Engineering" }, { label: "Design" }, { label: "Support" }],
              multiSelect: true,
              secret: false,
            },
          ],
        },
      });
      const answer = yield* asked(questionId);
      emit({ requestId, type: "questionResolved", questionId });

      return yield* say(
        `\n\nGot it: ${answer || "no preference"}. I'll draft the plan around that and check the venue's calendar next.`,
      );
    }
    yield* step(
      "s1",
      {
        kind: "search",
        title: `Searched mail for “${input.input.slice(0, 28)}”`,
        source: "Otter",
      },
      '{"threads": 4, "newest": "Q4 planning — draft agenda", "from": "priya@acme.example"}',
      900,
    );
    yield* step(
      "s2",
      {
        kind: "read",
        title: "Read Q4 planning — draft agenda",
        detail: "5 messages",
        source: "Otter",
      },
      "Tom: Offline search first, IMO.\nPriya: Sam, can you own item 3?",
      800,
    );
    if (text.includes("send") || text.includes("run") || text.includes("approve")) {
      yield* say("I have what I need. One step needs your say-so first.");
      const approvalId = `a-${requestId.slice(0, 6)}`;
      const command = 'gog send --to priya@acme.example --subject "Thursday at 2pm"';
      emit({
        requestId,
        type: "tool",
        id: "s3",
        step: { kind: "command", title: `Ran ${command}` },
      });
      emit({
        requestId,
        type: "approval",
        approval: {
          id: approvalId,
          kind: "command",
          title: "Run a command",
          detail: command,
          reason: "Sends an email from your account.",
          choices: ["once", "session", "always", "deny"],
        },
      });
      const decision = yield* asked(approvalId);
      emit({ requestId, type: "approvalResolved", approvalId });

      emit({
        requestId,
        type: "toolResult",
        id: "s3",
        output: decision === "deny" ? "(declined)" : "Sent.",
      });
      return yield* say(
        decision === "deny"
          ? "\n\nUnderstood, I left it unsent. The draft is in your Drafts."
          : "\n\nSent. Priya has the new time, and I moved it on the team calendar.",
      );
    }
    // The first conversation in the first made-up Gmail mailbox, linked as agents link Gmail's.
    if (text.includes("where is the email"))
      return yield* say(
        "Found it in your inbox. [Open the email](https://mail.google.com/mail/u/0/#inbox/190000000000001)",
      );
    yield* step(
      "s3",
      {
        kind: "web",
        title: "Opened otterware.app/changelog",
        detail: "https://otterware.app/mail/changelog",
      },
      "200 OK",
      700,
    );
    if (text.includes("take your time")) {
      yield* step(
        "s4",
        { kind: "command", title: "Ran gog search --since yesterday" },
        "14 threads",
        12_000,
      );
    }
    return yield* say(FINAL);
  });

  return {
    ...SETTINGS_CALLS[kind],
    settingsView: () => evaluate(() => SETTINGS_VIEW[kind] ?? {}),
    checkStatus: () =>
      evaluate(() => {
        return {
          installed: true,
          version: "demo",
          status: "ready",
          auth: { status: "authenticated" },
          models: DEMO_MODELS[id] ?? [{ slug: "demo", name: "Demo", isDefault: true }],
          model: null,
          sessions: true,
        };
      }),
    sendTurn: (input, settings, emit) =>
      Effect.gen(function* () {
        const stopped = yield* Deferred.make<void>();
        runs.set(input.requestId, stopped);
        try {
          if (
            yield* Effect.interruptible(
              Effect.raceFirst(
                run(input, settings, emit),
                Effect.as(Deferred.await(stopped), false),
              ),
            )
          ) {
            for (const text of steers.get(input.requestId) ?? [])
              emit({ requestId: input.requestId, type: "steerReturned", text });
            emit({ requestId: input.requestId, type: "done", responseId: null });
          } else if (Deferred.isDoneUnsafe(stopped)) {
            emit({ requestId: input.requestId, type: "error", message: "cancelled" });
          }
        } finally {
          runs.delete(input.requestId);
          steers.delete(input.requestId);
        }
      }),
    cancel: (requestId) => {
      const stop = runs.get(requestId);
      if (stop) Deferred.doneUnsafe(stop, Effect.void);
    },
    steer: (requestId, input) =>
      evaluate(() => {
        if (!runs.has(requestId)) return false;
        steers.set(requestId, [...(steers.get(requestId) ?? []), input]);
        return true;
      }),
    respondApproval: (_requestId, approvalId, decision: ApprovalDecision) =>
      evaluate(() => {
        const answer = waiting.get(approvalId);
        if (answer) Deferred.doneUnsafe(answer, Effect.succeed(decision));
        waiting.delete(approvalId);
      }),
    answerQuestion: (_requestId, questionId, answers) =>
      evaluate(() => {
        const answer = waiting.get(questionId);
        if (answer)
          Deferred.doneUnsafe(
            answer,
            Effect.succeed(answers ? Object.values(answers).flat().join(", ") : ""),
          );
        waiting.delete(questionId);
      }),
    watch: (_settings, _sessions, _started, _read, tell) => {
      tellBackground = tell;
      tell?.([...background]);
    },
    listSkills: () => evaluate(() => SKILLS),
    listSessions: (_settings, limit, everywhere) =>
      evaluate(() => fakeSessions(id, everywhere).slice(0, limit)),
    relatedSessions: (_settings, sessionId) =>
      evaluate(() => (id === DEMO_AGENTS.studio ? fakeRelatedSessions(sessionId) : [])),
    otherSessions: id === DEMO_AGENTS.brokk,
    readSession: (_settings, sessionId) => evaluate(() => fakeSession(id, sessionId)),
    readFile: (_settings, _sessionId, href) => evaluate(() => readFakeFile(href)),
    retitle: (_settings, _sessionId, name) =>
      evaluate(() => {
        if ("title" in name) return name.title;
        const words = name.message.trim().split(/\s+/).slice(0, 6).join(" ");
        return words ? words[0]!.toUpperCase() + words.slice(1) : null;
      }),
    deleteSession: () => evaluate(() => {}),
    schedules: scriptedSchedules(id),
    shutdown: () => {
      activity.close();
      for (const stop of runs.values()) Deferred.doneUnsafe(stop, Effect.void);
    },
  };
}
