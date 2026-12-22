import { recordKey } from "@otter/contracts/formats";
import * as S from "effect/Schema";
import * as Data from "effect/Data";
import { attempt, evaluate } from "@otter/shared/effects";
import * as Effect from "effect/Effect";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DEFAULT_API_URL } from "@otter/contracts/drive";

const profileFields = S.StructWithRest(
  S.Struct({
    apiUrl: S.mutableKey(S.String),
    accessToken: S.mutableKey(S.optional(S.NullOr(S.String))),
    apiKey: S.mutableKey(S.optional(S.NullOr(S.String))),
    folderId: S.mutableKey(S.optional(S.NullOr(S.String))),
    /** Read compatibility with CLI profiles created before personal drives. */
    organizationId: S.mutableKey(S.optional(S.NullOr(S.String))),
  }),
  [S.Record(recordKey, S.Unknown)],
);
export type Profile = typeof profileFields.Type;
const isProfile = S.is(profileFields);
const profileSchema = S.declare(isProfile);
const readProfile = S.decodeUnknownSync(profileSchema);
const readOptionalProfile = S.decodeUnknownSync(S.UndefinedOr(profileSchema));

export function mergeProfile(existing: Profile | undefined, update: Partial<Profile>): Profile {
  const profile: Profile = {
    apiUrl: DEFAULT_API_URL,
    ...existing,
    ...update,
  };
  if (
    Object.prototype.hasOwnProperty.call(update, "accessToken") &&
    update.accessToken === undefined
  ) {
    delete profile.accessToken;
  }
  if (Object.prototype.hasOwnProperty.call(update, "apiKey") && update.apiKey === undefined) {
    delete profile.apiKey;
  }
  return profile;
}

const configSchema = S.StructWithRest(
  S.Struct({
    activeProfile: S.mutableKey(S.String),
    profiles: S.Record(recordKey, S.mutableKey(S.Unknown)),
  }),
  [S.Record(recordKey, S.Unknown)],
);
type ConfigFile = typeof configSchema.Type;
const storedConfig = S.declare(S.is(configSchema));
const readStoredConfig = S.decodeUnknownSync(storedConfig);
const defaultConfig = (): ConfigFile => ({
  activeProfile: "default",
  profiles: { default: { apiUrl: DEFAULT_API_URL } },
});

export function configPath(): string {
  const root = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(root, "otterdrive", "config.json");
}

class ProfileFileMissing extends Data.TaggedError("ProfileFileMissing") {}
const readFileText = (path: string): Effect.Effect<string, Error | ProfileFileMissing> =>
  attempt(() => readFile(path, "utf8")).pipe(
    Effect.mapError((error) =>
      "code" in error && error.code === "ENOENT" ? new ProfileFileMissing() : error,
    ),
  );
const readProfiles = (path: string) =>
  readFileText(path).pipe(
    Effect.flatMap((text) => evaluate(() => readStoredConfig(JSON.parse(text)))),
    Effect.catchTag("ProfileFileMissing", () => Effect.succeed(null)),
  );

export const readConfig = Effect.fnUntraced(function* () {
  const current = yield* readProfiles(configPath());
  if (current) return current;
  // Copy legacy profiles once; subsequent logout must not resurrect old tokens.
  const config = yield* readProfiles(
    join(dirname(dirname(configPath())), "otterware", "config.json"),
  );
  if (!config) return defaultConfig();
  for (const [name, value] of Object.entries(config.profiles)) {
    if (isProfile(value)) config.profiles[name] = { ...value, apiUrl: migrateApiUrl(value.apiUrl) };
  }
  yield* writeConfig(config);
  return config;
});

function migrateApiUrl(url: string): string {
  return /^https:\/\/(?:app|drive)\.otterware\.dev\/?$/.test(url) ? DEFAULT_API_URL : url;
}

const writeConfig = Effect.fnUntraced(function* (
  config: ConfigFile,
): Effect.fn.Return<void, Error> {
  const path = configPath();
  const temporary = `${path}.${process.pid}.tmp`;
  yield* attempt(() => mkdir(dirname(path), { recursive: true, mode: 0o700 }));
  yield* attempt(() =>
    writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, {
      mode: 0o600,
    }),
  );
  yield* attempt(() => rename(temporary, path));
  yield* attempt(() => chmod(path, 0o600));
}, Effect.uninterruptible);

export const getProfile = Effect.fnUntraced(function* (name?: string): Effect.fn.Return<
  {
    name: string;
    profile: Profile;
  },
  Error
> {
  const config = yield* readConfig();
  const profileName =
    name ?? process.env.OTTERDRIVE_PROFILE ?? process.env.OTTERWARE_PROFILE ?? config.activeProfile;
  const stored = yield* evaluate(() =>
    readProfile(config.profiles[profileName] ?? { apiUrl: DEFAULT_API_URL }),
  );
  const profile: Profile = {
    ...stored,
    apiUrl: migrateApiUrl(process.env.OTTERDRIVE_URL ?? process.env.OTTERWARE_URL ?? stored.apiUrl),
  };
  profile.folderId ??= profile.organizationId;
  const token = process.env.OTTERDRIVE_TOKEN ?? process.env.OTTERWARE_TOKEN;
  if (token) {
    delete profile.apiKey;
    delete profile.accessToken;
    if (token.startsWith("otw_")) profile.apiKey = token;
    else profile.accessToken = token;
  }
  const folder =
    process.env.OTTERDRIVE_FOLDER ??
    process.env.OTTERWARE_FOLDER ??
    process.env.OTTERDRIVE_ORGANIZATION ??
    process.env.OTTERWARE_ORGANIZATION;
  if (folder) {
    profile.folderId = folder;
  }
  return { name: profileName, profile };
});

export const updateProfile = Effect.fnUntraced(function* (
  name: string,
  update: Partial<Profile>,
  makeActive = true,
): Effect.fn.Return<Profile, Error> {
  const config = yield* readConfig();
  const stored = yield* evaluate(() => readOptionalProfile(config.profiles[name]));
  const profile = mergeProfile(stored, update);
  config.profiles[name] = profile;
  if (makeActive) config.activeProfile = name;
  yield* writeConfig(config);
  return profile;
});

export const clearCredentials = Effect.fnUntraced(function* (
  name: string,
): Effect.fn.Return<void, Error> {
  const config = yield* readConfig();
  const profile = yield* evaluate(() => readOptionalProfile(config.profiles[name]));
  if (profile) {
    delete profile.accessToken;
    delete profile.apiKey;
    config.profiles[name] = profile;
    yield* writeConfig(config);
  }
});
