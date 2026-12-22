import { TOOL_OUTPUT_CHARS, TextStream, hermesStep, type Emit } from "@otter/core/extension-kit";
import { authHeaders, contentText, parseJson, readSse, type Ready } from "./http.ts";

type ResponsesTurn = {
  requestId: string;
  input: string;
  previousResponseId?: string;
  modelFields: Record<string, unknown>;
  ready: Ready;
  signal: AbortSignal;
  resetIdle: () => void;
  emit: Emit;
};

type Reply = { requestId: string; emit: Emit; text: TextStream; responseId: string | null };

type Item = {
  type?: string;
  id?: string;
  content?: unknown;
  name?: string;
  arguments?: string;
  output?: { text?: string }[] | string;
};

export async function streamResponsesTurn(turn: ResponsesTurn): Promise<void> {
  const { requestId, emit } = turn;
  const response = await postTurn(turn);
  if (response.status === 401) return emit({ requestId, type: "error", message: "unauthorized" });
  if (!response.ok || !response.body)
    return emit({ requestId, type: "error", message: `http_${response.status}` });

  const reply: Reply = { requestId, emit, text: new TextStream(requestId, emit), responseId: null };
  const receive = (_name: string | null, json: string) => {
    const event = json === "[DONE]" ? null : parseJson(json);
    if (event) onResponsesEvent(reply, event);
  };
  await readSse(response.body, receive, turn.resetIdle);
  emit({ requestId, type: "done", responseId: reply.responseId });
}

function postTurn({ ready, modelFields, input, previousResponseId, signal }: ResponsesTurn) {
  return fetch(`${ready.baseUrl}/responses`, {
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
    signal,
  });
}

function onResponsesEvent(reply: Reply, event: Record<string, unknown>): void {
  switch (event.type) {
    case "response.created":
    case "response.completed":
      return keepResponseId(reply, event.response as { id?: string } | undefined);
    case "response.output_text.delta":
      return reply.text.append(String(event.delta ?? ""));
    case "response.output_item.added":
      return onItemAdded(reply, (event.item ?? {}) as Item);
    case "response.output_item.done":
      return showMessage(reply, (event.item ?? {}) as Item);
    case "response.failed":
      return showFailure(reply, event.response as { error?: { message?: string } } | undefined);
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

function showFailure(
  { requestId, emit }: Reply,
  response: { error?: { message?: string } } | undefined,
): void {
  const reason = response?.error?.message;
  emit({ requestId, type: "error", message: reason ? `agent_error: ${reason}` : "agent_error" });
}
