import * as Effect from "effect/Effect";
import { expect, it } from "vite-plus/test";
import { createStorageBackendInputSchema, createUploadInputSchema } from "@otter/contracts/drive";
import { requestBody, respond, type HttpError } from "./http";

const upload = requestBody(createUploadInputSchema);
const storage = requestBody(createStorageBackendInputSchema);

function invalid(body: unknown, read: (request: Request) => Effect.Effect<unknown, HttpError>) {
  const request = new Request("https://drive.test", { method: "POST", body: JSON.stringify(body) });
  return Effect.runPromise(respond(Effect.as(read(request), new Response())));
}

it("reports every invalid upload field at its v1 path in manifest order", async () => {
  const response = await invalid(
    {
      entryPath: "x",
      files: [{ path: "../file", contentType: "text/plain", size: -1.5, sha256: "hash" }],
    },
    upload,
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: {
      code: "validation_error",
      message: "The request was invalid.",
      details: [
        {
          expected: "string",
          code: "invalid_type",
          path: ["label"],
          message: "Invalid input: expected string, received undefined",
        },
        { code: "custom", path: ["files", 0, "path"], message: "Invalid input" },
        {
          expected: "int",
          format: "safeint",
          code: "invalid_type",
          path: ["files", 0, "size"],
          message: "Invalid input: expected int, received number",
        },
      ],
    },
  });
});

it("reports Azure credential conflicts alongside field errors without echoing credentials", async () => {
  const response = await invalid(
    {
      provider: "azure",
      name: "  ",
      account: "example",
      container: "docs",
      accountKey: "private-key",
      sasToken: "private-token",
    },
    storage,
  );
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({
    error: {
      code: "validation_error",
      message: "The request was invalid.",
      details: [
        {
          origin: "string",
          code: "too_small",
          minimum: 1,
          inclusive: true,
          path: ["name"],
          message: "Too small: expected string to have >=1 characters",
        },
        {
          code: "custom",
          path: ["accountKey"],
          message: "Give either an account key or a SAS token.",
        },
      ],
    },
  });
});
