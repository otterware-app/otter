import { setTestHttpClient, testHttpClient } from "@otter/core/testing";

export type Route = (url: URL, request: Request) => Response | Promise<Response>;
export type Call = { url: URL; request: Request };

export function serveHermes(answer: Route) {
  const calls: Call[] = [];
  setTestHttpClient(
    testHttpClient(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      calls.push({ url, request });
      return answer(url, request);
    }),
  );
  return calls;
}
