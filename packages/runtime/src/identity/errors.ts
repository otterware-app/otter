import * as Data from "effect/Data";
export const OTTER_SIGNED_OUT_MESSAGE = "Not signed in to Otter.";

export class RelayError extends Data.TaggedError("RelayError")<{
  status: number;
  message: string;
}> {
  constructor(status: number, message: string) {
    super({ status, message });
  }
}
