import * as Effect from "effect/Effect";
import {
  broadcast,
  onOtterAccountChange,
  subscribe,
  type ConnectionProvider,
  type CoreExtension,
} from "@otter/core/extension-kit";
import { manifest } from "../manifest.ts";
import { operations } from "./operations.ts";
import { authorizeTodoist, disconnectTodoist, todoistStatus } from "./todoist.ts";

const instance = () => ({
  id: "device",
  label: manifest.name,
  signedIn: true,
  resources: [{ kind: "tasks", granted: true, enabled: true, needs: [] }],
});

const authorize = (origin?: number) => Effect.as(authorizeTodoist(origin), instance());

const todoist: ConnectionProvider = {
  id: manifest.id,
  title: manifest.name,
  resources: ["tasks"],
  list: () => Effect.map(todoistStatus(), (status) => (status.connected ? [instance()] : [])),
  connect: (_, origin) => authorize(origin),
  reauthorize: (_, _options, origin) => authorize(origin),
  disconnect: () => disconnectTodoist(),
};

export default {
  manifest,
  accountOperations: operations,
  activate({ registerConnectionProvider }) {
    registerConnectionProvider(todoist);
    return subscribe(() => onOtterAccountChange(() => broadcast("todoist:changed")));
  },
} satisfies CoreExtension;
