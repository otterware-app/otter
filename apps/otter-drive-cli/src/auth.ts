import * as S from "effect/Schema";
import type { RunCommand } from "./index";
import { attempt } from "@otter/shared/effects";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import { deviceCodeResponseSchema, deviceTokenResponseSchema } from "@otter/contracts/drive";
import type { Command } from "commander";
import open from "open";
import pc from "picocolors";
import { ApiClient, type ApiFailure } from "./client";
import { clearCredentials, configPath, getProfile, updateProfile } from "./config";
import type { GlobalOptions } from "./output";
import { note, printJson, success } from "./output";

const readDeviceCodeResponse = S.decodeUnknownEffect(deviceCodeResponseSchema);
const readDeviceTokenResponse = S.decodeUnknownEffect(deviceTokenResponseSchema);

interface LoginOptions {
  apiKey?: string;
  open: boolean;
  url?: string;
}

function globalOptions(command: Command): GlobalOptions {
  return command.optsWithGlobals<GlobalOptions>();
}

const expired = () => Effect.fail(new Error("The login code expired before it was approved."));

export const pollDeviceToken = Effect.fn("Drive.login")(function* (
  client: ApiClient,
  code: { device_code: string; interval?: number | undefined },
  expiresAt: number,
) {
  let interval = Math.max(1, code.interval ?? 5) * 1_000;
  const remaining = expiresAt - (yield* Clock.currentTimeMillis);
  if (remaining <= 0) return yield* expired();
  const poll = Effect.gen(function* (): Effect.fn.Return<
    typeof deviceTokenResponseSchema.Type,
    Error | ApiFailure
  > {
    yield* Effect.sleep(interval);
    if ((yield* Clock.currentTimeMillis) >= expiresAt) return yield* expired();
    const response = yield* client.post("/api/auth/device/token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code.device_code,
      client_id: "otterdrive-cli",
    });
    return yield* readDeviceTokenResponse(response);
  });
  return yield* poll.pipe(
    Effect.catchTag("ApiFailure", (error) => {
      if (error.code === "slow_down") interval += 5_000;
      if (error.code === "slow_down" || error.code === "authorization_pending")
        return Effect.succeed(null);
      return error.code === "expired_token" ? expired() : Effect.fail(error);
    }),
    Effect.repeat({ while: (token) => token === null }),
    Effect.flatMap((token) => (token ? Effect.succeed(token) : expired())),
    Effect.timeoutOrElse({ duration: remaining, orElse: expired }),
  );
});

export function registerAuthCommands(program: Command, run: RunCommand): void {
  const auth = program.command("auth").description("Authenticate this machine");

  auth
    .command("login")
    .description("Log in using a browser or an API key")
    .option("--api-key <key>", "Use an existing agent API key")
    .option("--url <url>", "Otter Drive application URL")
    .option("--no-open", "Do not open the browser automatically")
    .action(
      run(
        Effect.fnUntraced(function* (options: LoginOptions, command: Command) {
          const globals = globalOptions(command);
          const { name, profile: storedProfile } = yield* getProfile(globals.profile);
          const profile = { apiUrl: options.url ?? storedProfile.apiUrl };

          if (options.apiKey) {
            const client = new ApiClient({ ...profile, apiKey: options.apiKey });
            const me = yield* client.get("/api/v1/me");
            yield* updateProfile(name, {
              apiUrl: profile.apiUrl,
              apiKey: options.apiKey,
              accessToken: undefined,
            });
            if (globals.json) printJson(me);
            else success(`Authenticated profile ${pc.bold(name)} with an API key.`);
            return;
          }

          const client = new ApiClient(profile);
          const code = yield* readDeviceCodeResponse(
            yield* client.post("/api/auth/device/code", {
              client_id: "otterdrive-cli",
              scope: "openid profile email offline_access",
            }),
          );
          const expiresAt = Date.now() + code.expires_in * 1_000;
          const verificationUrl = new URL(
            code.verification_uri_complete ?? code.verification_uri,
            profile.apiUrl,
          ).toString();

          process.stdout.write(`\nEnter ${pc.bold(pc.cyan(code.user_code))} at:\n`);
          process.stdout.write(`${verificationUrl}\n\n`);
          if (options.open) yield* attempt(() => open(verificationUrl));
          const token = yield* pollDeviceToken(client, code, expiresAt);
          yield* updateProfile(name, {
            apiUrl: profile.apiUrl,
            accessToken: token.access_token,
            apiKey: undefined,
          });
          if (globals.json) printJson(token);
          else success(`Authenticated profile ${pc.bold(name)}.`);
        }),
      ),
    );

  auth
    .command("status")
    .description("Show the current authenticated identity")
    .action(
      run(
        Effect.fnUntraced(function* (_options: unknown, command: Command) {
          const globals = globalOptions(command);
          const { name, profile } = yield* getProfile(globals.profile);
          if (!profile.accessToken && !profile.apiKey) {
            const status = {
              authenticated: false,
              profile: name,
              apiUrl: profile.apiUrl,
            };
            if (globals.json) printJson(status);
            else note(`Profile ${pc.bold(name)} is not authenticated.`);
            return;
          }
          const me = yield* new ApiClient(profile).get("/api/v1/me");
          if (globals.json) printJson({ profile: name, ...asRecord(me) });
          else {
            success(`Profile ${pc.bold(name)} is authenticated.`);
            printJson(me);
          }
        }),
      ),
    );

  auth
    .command("logout")
    .description("Remove locally stored credentials")
    .action(
      run(
        Effect.fnUntraced(function* (_options: unknown, command: Command) {
          const globals = globalOptions(command);
          const { name } = yield* getProfile(globals.profile);
          yield* clearCredentials(name);
          if (globals.json) printJson({ success: true, profile: name });
          else success(`Removed credentials for profile ${pc.bold(name)}.`);
        }),
      ),
    );

  auth
    .command("config-path")
    .description("Print where credentials are stored")
    .action(run(() => Effect.sync(() => note(configPath()))));
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? { ...value } : { value };
}
