import { utf8Encode } from "@otter/shared/bytes";

// React Native's constructed Response lacks a body stream and reads strings through
// FileReader, which cannot read Expo Blobs. Expo handles network responses separately.
export function reply(bytes: Uint8Array, init: ResponseInit) {
  const response = new Response(bytes as BodyInit, init);
  if (!response.body) {
    Object.defineProperty(response, "body", {
      value: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
    });
  }
  return response;
}

export function json(body: unknown, status = 200, headers?: Record<string, string>) {
  if (status === 204) return new Response(null, { status });
  return reply(utf8Encode(JSON.stringify(body)), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}
