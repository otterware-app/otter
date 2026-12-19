import { UserError } from "@otter/core";

import { SECRETS_UNAVAILABLE } from "../backend-protocol.ts";
import { logger } from "../logger.ts";
import { requestMain } from "../main-link.ts";

function keychainFailure(error: unknown): never {
  if (!(error instanceof Error) || error.message !== SECRETS_UNAVAILABLE) throw error;
  logger.warn("secrets", "the keychain is unavailable");
  throw new UserError(SECRETS_UNAVAILABLE);
}

export const sealSecret = (text: string) => requestMain("seal", { text }).catch(keychainFailure);

export const unsealMany = (items: string[]) =>
  requestMain("unsealMany", { items }).catch(keychainFailure);
