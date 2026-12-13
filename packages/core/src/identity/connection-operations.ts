import { attempt, type Operations } from "../runtime/effects.ts";
import type { ConnectionOperations } from "@otter/contracts/operations";
import { listConnections } from "./connections.ts";

export const connections: Operations<ConnectionOperations> = {
  list: () => attempt(() => listConnections()),
};
