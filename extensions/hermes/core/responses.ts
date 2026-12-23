import * as Effect from "effect/Effect";
import * as S from "effect/Schema";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  evaluate,
  logger,
  TOOL_OUTPUT_CHARS,
  TextStream,
  hermesStep,
  type Emit,
} from "@otter/core/extension-kit";
import { authHeaders, contentText, field, request, readSse, type Ready } from "./http.ts";

type ResponsesTurn = {
  requestId: string;
  input: string;
  previousResponseId?: string;
  modelFields: Record<string, unknown>;
  ready: Ready;
  idle: number;
  emit: Emit;
};

type Reply = { requestId: string; emit: Emit; text: TextStream; responseId: string | null };

const itemSchema = S.Struct({
  type: field,
  id: field,
  content: S.optional(S.Unknown),
  name: field,
  arguments: field,
  output: S.optional(
    S.Union([
      S.Array(
        S.Struct({ text: field }).pipe(S.catchDecoding(() => Effect.succeed(Option.some({})))),
      ),
      S.String,
    ]),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
});
type Item = typeof itemSchema.Type;
const responseEvent = S.Struct({
  type: field,
  delta: field,
  item: S.optional(itemSchema).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
  response: S.optional(
    S.Struct({
      id: field,
      error: S.optional(S.Struct({ message: field })).pipe(
        S.catchDecoding(() => Effect.succeed(Option.some(undefined))),
      ),
    }),
  ).pipe(S.catchDecoding(() => Effect.succeed(Option.some(undefined)))),
});
const readResponseEvent = S.decodeUnknownOption(responseEvent);

export const streamResponsesTurn = Effect.fnUntraced(function* (turn: ResponsesTurn) {
  const { requestId, emit } = turn;
  const reply: Reply = { requestId, emit, text: new TextStream(requestId, emit), responseId: null };
  let failure: string | undefined;
  yield* readSse(postTurn(turn), turn.idle, readResponseEvent).pipe(
    Stream.runForEachWhile((event) =>
      evaluate(() => {
        if (event.type === "response.failed") {
          const reason = event.response?.error?.message;
          failure = reason ? `agent_error: ${reason}` : "agent_error";
          return false;
        }
        onResponsesEvent(reply, event);
        return event.type !== "response.completed";
      }),
    ),
    Effect.catchTag("ProviderSignedOut", () =>
      Effect.sync(() => {
        failure = "unauthorized";
      }),
    ),
    Effect.catchTag(
      [
        "ProviderRefused",
        "ProviderNotFound",
        "ProviderTimedOut",
        "ProviderOffline",
        "ProviderRateLimited",
      ],
      (error) =>
        Effect.sync(() => {
          if (error.status !== undefined) failure = `http_${error.status}`;
          else if (error._tag === "ProviderTimedOut") {
            failure = "timeout";
            logger.info("agent", "hermes turn failed", { requestId, message: failure });
          } else failure = "unreachable";
        }),
    ),
  );
  if (failure) emit({ requestId, type: "error", message: failure });
  else emit({ requestId, type: "done", responseId: reply.responseId });
});

function postTurn({ ready, modelFields, input, previousResponseId }: ResponsesTurn) {
  return request(`${ready.baseUrl}/responses`, {
    method: "POST",
    headers: authHeaders(ready.key, true),
    body: JSON.stringify({
      model: ready.agentModel,
      ...modelFields,
      input,
      stream: true,
      store: true,
      ...(previousResponseId ? { previous_response_id: previousResponseId } : {}),
    }),
  });
}

function onResponsesEvent(reply: Reply, event: typeof responseEvent.Type): void {
  switch (event.type) {
    case "response.created":
    case "response.completed":
      return keepResponseId(reply, event.response);
    case "response.output_text.delta":
      return reply.text.append(String(event.delta ?? ""));
    case "response.output_item.added":
      return onItemAdded(reply, event.item ?? {});
    case "response.output_item.done":
      return showMessage(reply, event.item ?? {});
  }
}

function keepResponseId(reply: Reply, response: { id?: string } | undefined): void {
  if (response?.id) reply.responseId = response.id;
}

function onItemAdded(reply: Reply, item: Item): void {
  const { requestId, emit, text } = reply;
  if (item.type === "message") {
    text.start(item.id);
    showMessage(reply, item);
  } else if (item.type === "function_call")
    emit({ requestId, type: "tool", step: hermesStep(item.name ?? "tool", item.arguments) });
  else if (item.type === "function_call_output")
    emit({ requestId, type: "toolResult", output: outputText(item).slice(0, TOOL_OUTPUT_CHARS) });
}

function showMessage({ text }: Reply, item: Item): void {
  if (item.type === "message") text.snapshot(contentText(item.content));
}

function outputText({ output }: Item): string {
  if (typeof output === "string") return output;
  return (output ?? []).map((part) => part?.text ?? "").join("");
}
