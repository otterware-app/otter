export const OTTER_SIGNED_OUT_MESSAGE = "Not signed in to Otter.";

export class RelayError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RelayError";
  }
}
